// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The design in 3D: drag to turn about the point under the cursor, scroll to
// zoom, click a part to pick it.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { OrbitPivot } from "../components/viewport/OrbitPivot";
import { pickingEvents } from "../components/viewport/pickingEvents";
import { modelFormat } from "./contract";
import { GraphicsCanvas } from "./GraphicsCanvas";
import type { ReadReply, ReadRequest } from "./modelReader.worker";
import type { ModelBody } from "./readModel";
import { useLoaded, type Loaded } from "./useLoaded";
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

/** Where the view stands, kept while the canvas is away. */
interface Pose {
  position: THREE.Vector3;
  up: THREE.Vector3;
  target: THREE.Vector3;
}

function framing(bounds: THREE.Sphere, aspect: number): Pose {
  const half = THREE.MathUtils.degToRad(FIELD_OF_VIEW_DEG / 2);
  // The narrower of the two half angles, so a tall phone view fits too.
  const narrow = Math.atan(Math.tan(half) * Math.min(1, aspect));
  const distance = bounds.radius / Math.sin(narrow);
  return {
    position: bounds.center.clone().addScaledVector(VIEW_DIRECTION, distance),
    up: new THREE.Vector3(0, 0, 1),
    target: bounds.center.clone(),
  };
}

/** The camera, its controls and the light. */
function Stage({
  bounds,
  pose,
}: {
  bounds: THREE.Sphere;
  pose: MutableRefObject<Pose | null>;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);
  const [start] = useState(
    () => pose.current ?? framing(bounds, size.width / size.height),
  );
  const controls = useRef<OrbitControlsImpl>(null);

  // The clip planes close around the model, wherever the camera goes: far
  // from it, touching faces do not flicker; close up, nothing is cut open.
  const clip = useCallback(() => {
    const distance = camera.position.distanceTo(bounds.center);
    const reach = bounds.radius * 1.01;
    camera.near = Math.max(distance - reach, bounds.radius / 1000);
    camera.far = Math.max(distance + reach, camera.near * 2);
    camera.updateProjectionMatrix();
  }, [bounds, camera]);

  useLayoutEffect(() => {
    camera.position.copy(start.position);
    camera.up.copy(start.up);
    camera.lookAt(start.target);
    clip();
    controls.current?.update();
    invalidate();
  }, [start, camera, clip, invalidate]);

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
      <OrbitControls
        ref={controls}
        target={start.target}
        enableDamping={false}
        enableRotate={false}
        zoomToCursor
        makeDefault
        onChange={() => {
          if (!controls.current) return;
          clip();
          pose.current = {
            position: camera.position.clone(),
            up: camera.up.clone(),
            target: controls.current.target.clone(),
          };
        }}
      />
      <OrbitPivot />
    </>
  );
}

export function useModel(url: string, path: string): Loaded<ModelBody[]> {
  return useLoaded(
    useCallback(() => {
      const format = modelFormat(path);
      if (format === null)
        return Promise.reject(new Error(`${path} is not STEP or STL`));
      return readInWorker({ url, format });
    }, [url, path]),
  );
}

export function ModelView({
  model,
  selected,
  onSelect,
}: {
  model: Loaded<ModelBody[]>;
  /** The picked part's name; the others fade. */
  selected: string | null;
  onSelect: (name: string | null) => void;
}) {
  const bodies = model.state === "ready" ? model.value : null;
  const bounds = useMemo(() => bodies && boundsOf(bodies), [bodies]);
  const pose = useRef<Pose | null>(null);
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
        <GraphicsCanvas
          flat
          frameloop="demand"
          events={pickingEvents}
          camera={{ fov: FIELD_OF_VIEW_DEG, up: [0, 0, 1] }}
          onPointerMissed={() => onSelect(null)}
        >
          <Stage bounds={bounds} pose={pose} />
          {bodies.map((body, index) => (
            <Body
              key={index}
              body={body}
              faded={selected !== null && body.name !== selected}
              onPick={() => onSelect(body.name === selected ? null : body.name)}
            />
          ))}
        </GraphicsCanvas>
      )}
    </div>
  );
}
