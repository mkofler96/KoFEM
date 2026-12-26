// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A canvas that holds the browser's graphics (a WebGL context) only while it
// is on screen. A browser has few to give, and Safari keeps those of pages
// that were left and of tabs in the background, until it refuses new ones.

import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Canvas, type CanvasProps } from "@react-three/fiber";
import * as THREE from "three";
import styles from "./community.module.css";

// Refused or lost graphics are asked for again after these waits.
const RETRY_AFTER_MS = [500, 2000];

type View = "shown" | "hidden" | "waiting" | "refused";

class NoGraphics extends Error {}

class RefusalBoundary extends Component<
  { onRefused: () => void; children: ReactNode },
  { error: unknown }
> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown) {
    if (error instanceof NoGraphics) this.props.onRefused();
  }

  render() {
    const { error } = this.state;
    if (error !== null && !(error instanceof NoGraphics)) throw error;
    return error === null ? this.props.children : null;
  }
}

export function GraphicsCanvas(props: Omit<CanvasProps, "gl">) {
  const [view, setView] = useState<View>(() =>
    document.hidden ? "hidden" : "shown",
  );
  // Lost graphics do not come back to the same canvas: each try has its own.
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const release = useRef<(() => void) | null>(null);

  const show = useCallback(() => {
    failures.current = 0;
    setAttempt((count) => count + 1);
    setView("shown");
  }, []);

  const failed = useCallback(() => {
    release.current?.();
    failures.current += 1;
    setView(failures.current > RETRY_AFTER_MS.length ? "refused" : "waiting");
  }, []);

  useEffect(() => {
    if (view !== "waiting") return;
    const timer = setTimeout(
      () => {
        setAttempt((count) => count + 1);
        setView("shown");
      },
      RETRY_AFTER_MS[failures.current - 1],
    );
    return () => clearTimeout(timer);
  }, [view]);

  useEffect(() => {
    let hidden = document.hidden;
    // At once: a page kept for the Back button runs no more timers.
    const hide = () => {
      hidden = true;
      release.current?.();
      setView("hidden");
    };
    const reveal = () => {
      if (!hidden || document.hidden) return;
      hidden = false;
      show();
    };
    const onVisibility = () => (document.hidden ? hide() : reveal());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", reveal);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", reveal);
      release.current?.();
    };
  }, [show]);

  const createRenderer = useCallback(
    (canvas: HTMLCanvasElement | OffscreenCanvas) => {
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          canvas,
          antialias: true,
          alpha: true,
        });
      } catch (err) {
        throw new NoGraphics(String(err));
      }
      canvas.addEventListener("webglcontextlost", failed);
      release.current = () => {
        release.current = null;
        canvas.removeEventListener("webglcontextlost", failed);
        renderer.forceContextLoss();
      };
      return renderer;
    },
    [failed],
  );

  if (view === "refused")
    return (
      <div className={styles.viewText}>
        <p role="alert">No 3D view: the browser has no graphics left</p>
        <button className={styles.button} onClick={show}>
          Try again
        </button>
      </div>
    );
  if (view !== "shown") return null;
  return (
    <RefusalBoundary key={attempt} onRefused={failed}>
      <Canvas {...props} gl={createRenderer} />
    </RefusalBoundary>
  );
}
