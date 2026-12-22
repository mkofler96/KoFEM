// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The design in 3D: drag to turn, scroll to zoom, click a part to pick it.

import { useCallback, useEffect, useMemo } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { modelFormat } from "./contract";
import type { ReadReply, ReadRequest } from "./modelReader.worker";
import type { ModelBody } from "./readModel";
import { useLoaded } from "./useLoaded";
import styles from "./community.module.css";

const PLAIN_COLOR = "#8fa3ba";
const EDGE_COLOR = "#1f2937";
const FADED_OPACITY = 0.12;
// Edges sharper than this are drawn, so tessellated curves stay smooth.
const EDGE_ANGLE_DEG = 40;
const FIELD_OF_VIEW_DEG = 35;
// From the front right, above; z is up, as in CAD.
const VIEW_DIRECTION = new THREE.Vector3(0.7, -1, 0.6).normalize();

function readInWorker(request: ReadRequest): Promise<ModelBody[]> {
  const worker = new Worker(
    new URL("./modelReader.worker.ts", import.meta.url),
    { type: "module" },
  );
  return new Promise<ModelBody[]>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ReadReply>) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.bodies);
    worker.onerror = (event) =>
      reject(new Error(event.message || "The 3D reader did not start"));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

function geometryOf(body: ModelBody): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(body.positions, 3),
  );
  if (body.indices)
    geometry.setIndex(new THREE.BufferAttribute(body.indices, 1));
  if (body.normals)
    geometry.setAttribute("normal", new THREE.BufferAttribute(body.normals, 3));
  else geometry.computeVertexNormals();
  return geometry;
}

function Body({
  body,
  faded,
  onPick,
}: {
  body: ModelBody;
  faded: boolean;
  onPick: () => void;
}) {
  const geometry = useMemo(() => geometryOf(body), [body]);
  // An STL has every triangle on its own, too many to search for edges.
  const edges = useMemo(
    () =>
      body.indices ? new THREE.EdgesGeometry(geometry, EDGE_ANGLE_DEG) : null,
    [body, geometry],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      edges?.dispose();
    },
    [geometry, edges],
  );
  const color = useMemo(
    () =>
      body.color
        ? new THREE.Color().setRGB(...body.color, THREE.LinearSRGBColorSpace)
        : new THREE.Color(PLAIN_COLOR),
    [body],
  );
  return (
    <group>
      <mesh
        geometry={geometry}
        onClick={(event) => {
          // The end of a drag is not a pick.
          if (event.delta > 4) return;
          event.stopPropagation();
          onPick();
        }}
      >
        <meshStandardMaterial
          key={String(faded)}
          color={color}
          roughness={0.75}
          side={THREE.DoubleSide}
          transparent={faded}
          opacity={faded ? FADED_OPACITY : 1}
          depthWrite={!faded}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      </mesh>
      {edges && !faded && (
        <lineSegments geometry={edges}>
          <lineBasicMaterial color={EDGE_COLOR} transparent opacity={0.45} />
        </lineSegments>
      )}
    </group>
  );
}

function boundsOf(bodies: ModelBody[]): THREE.Sphere {
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (const { positions } of bodies)
    for (let i = 0; i < positions.length; i += 3)
      box.expandByPoint(point.fromArray(positions, i));
  return box.getBoundingSphere(new THREE.Sphere());
}

/** Frames `bounds` once, and lights it from beside the camera. */
function Stage({ bounds }: { bounds: THREE.Sphere }) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    const half = THREE.MathUtils.degToRad(FIELD_OF_VIEW_DEG / 2);
    // The narrower of the two half angles, so a tall phone view fits too.
    const narrow = Math.atan(Math.tan(half) * Math.min(1, camera.aspect));
    const distance = bounds.radius / Math.sin(narrow);
    camera.position
      .copy(bounds.center)
      .addScaledVector(VIEW_DIRECTION, distance);
    camera.near = distance / 100;
    camera.far = distance * 100;
    camera.lookAt(bounds.center);
    camera.updateProjectionMatrix();
    invalidate();
  }, [bounds, camera, invalidate]);
  return (
    <>
      <hemisphereLight
        args={["#ffffff", "#8a93a3", 1.9]}
        position={[0, 0, 1]}
      />
      <directionalLight
        intensity={1.6}
        position={[
          bounds.center.x + bounds.radius,
          bounds.center.y - 2 * bounds.radius,
          bounds.center.z + 3 * bounds.radius,
        ]}
      />
      <OrbitControls target={bounds.center} enableDamping={false} makeDefault />
    </>
  );
}

export function ModelView({
  url,
  path,
  selected,
  onSelect,
}: {
  url: string;
  path: string;
  /** The picked part's name; the others fade. */
  selected: string | null;
  onSelect: (name: string | null) => void;
}) {
  const model = useLoaded(
    useCallback(() => {
      const format = modelFormat(path);
      if (format === null)
        return Promise.reject(new Error(`${path} is not STEP or STL`));
      return readInWorker({ url, format });
    }, [url, path]),
  );
  const bodies = model.state === "ready" ? model.value : null;
  const bounds = useMemo(() => bodies && boundsOf(bodies), [bodies]);
  // A part the file does not name fades nothing.
  const picked =
    selected !== null && bodies?.some((body) => body.name === selected)
      ? selected
      : null;
  return (
    <div
      className={styles.view}
      data-testid="model-view"
      data-state={model.state}
    >
      {model.state === "loading" && (
        <p className={styles.viewText}>Loading 3D view…</p>
      )}
      {model.state === "failed" && (
        <p className={styles.viewText} role="alert">
          No 3D view: {model.reason}
        </p>
      )}
      {bodies && bounds && (
        <Canvas
          flat
          frameloop="demand"
          gl={{ antialias: true }}
          camera={{ fov: FIELD_OF_VIEW_DEG, up: [0, 0, 1] }}
          onPointerMissed={() => onSelect(null)}
        >
          <Stage bounds={bounds} />
          {bodies.map((body, index) => (
            <Body
              key={index}
              body={body}
              faded={picked !== null && body.name !== picked}
              onPick={() => onSelect(body.name === selected ? null : body.name)}
            />
          ))}
        </Canvas>
      )}
    </div>
  );
}
