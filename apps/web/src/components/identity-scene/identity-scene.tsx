"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";
import {
  FALLBACK_SCENE_PALETTE,
  observeScenePalette,
  readScenePalette,
  type ScenePalette,
} from "@/lib/design/scene-palette";
import type { RingTone, SceneVisual } from "./mapping";

/**
 * The 3D identity scene. Client-only, mounted through `next/dynamic` with
 * `ssr: false` by the panel; this module imports three.js and is never part of
 * the dashboard's initial bundle.
 *
 * All geometry is generated here — no textures, no models. Colours are read from
 * the design tokens at mount and fall back to the palette constants if a token
 * is missing.
 */
export type { ScenePalette } from "@/lib/design/scene-palette";

const RING_RADIUS = 2.05;
const RING_TUBE = 0.015;

interface RingProps {
  readonly rotation: [number, number, number];
  readonly color: string;
  readonly tone: RingTone;
  readonly name: string;
}

function Ring({ rotation, color, tone, name }: RingProps) {
  const opacity = tone === "dim" ? 0.22 : 0.9;
  return (
    <mesh rotation={rotation} name={name}>
      <torusGeometry args={[RING_RADIUS, RING_TUBE, 8, 160]} />
      <meshBasicMaterial color={color} transparent opacity={opacity} toneMapped={false} />
    </mesh>
  );
}

/** Instanced node points distributed along each ring; no external assets. */
function NodeNetwork({
  palette,
  visual,
}: {
  readonly palette: ScenePalette;
  readonly visual: SceneVisual;
}) {
  const points = useRef<THREE.Points | null>(null);
  const geometry = useMemo(() => {
    const positions: number[] = [];
    const colors: number[] = [];
    const ringSpecs: readonly { color: string; tone: RingTone; tilt: number }[] = [
      { color: palette.local, tone: visual.localRing, tilt: 0.35 },
      { color: palette.cloud, tone: visual.cloudRing, tilt: -0.5 },
      {
        color: palette.hybrid,
        tone: visual.localRing === "lit" && visual.cloudRing === "lit" ? "lit" : "dim",
        tilt: 0,
      },
    ];
    for (const spec of ringSpecs) {
      const count = 72;
      const colour = new THREE.Color(spec.color);
      for (let index = 0; index < count; index += 1) {
        const angle = (index / count) * Math.PI * 2;
        const x = Math.cos(angle) * RING_RADIUS;
        const y = Math.sin(angle) * RING_RADIUS;
        const z = Math.sin(angle * 2) * 0.04;
        const rotated = new THREE.Vector3(x, y, z).applyEuler(
          new THREE.Euler(spec.tilt, spec.tilt / 2, 0),
        );
        positions.push(rotated.x, rotated.y, rotated.z);
        const strength = spec.tone === "dim" ? 0.18 : 0.9;
        colors.push(colour.r * strength, colour.g * strength, colour.b * strength);
      }
    }
    const buffer = new THREE.BufferGeometry();
    buffer.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    buffer.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    return buffer;
  }, [palette, visual.localRing, visual.cloudRing]);

  // Manual geometry is not owned by the reconciler, so dispose it explicitly.
  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <points ref={points} geometry={geometry} name="node-network">
      <pointsMaterial
        size={0.045}
        vertexColors
        sizeAttenuation
        transparent
        opacity={0.95}
        toneMapped={false}
      />
    </points>
  );
}

function Nucleus({
  palette,
  animate,
}: {
  readonly palette: ScenePalette;
  readonly animate: boolean;
}) {
  const mesh = useRef<THREE.Mesh | null>(null);
  useFrame((_, delta) => {
    if (!animate || mesh.current === null) return;
    mesh.current.rotation.y += delta * 0.16;
    mesh.current.rotation.x += delta * 0.05;
  });
  return (
    <mesh ref={mesh} name="nucleus">
      <icosahedronGeometry args={[0.82, 1]} />
      <meshStandardMaterial
        color={palette.nucleus}
        flatShading
        metalness={0.45}
        roughness={0.35}
        emissive={palette.local}
        emissiveIntensity={0.08}
      />
    </mesh>
  );
}

function TransferPulse({
  palette,
  animate,
}: {
  readonly palette: ScenePalette;
  readonly animate: boolean;
}) {
  const mesh = useRef<THREE.Mesh | null>(null);
  const phase = useRef(0);
  useFrame((_, delta) => {
    if (!animate || mesh.current === null) return;
    phase.current = (phase.current + delta * 0.8) % 1;
    const t = phase.current;
    mesh.current.position.set(-RING_RADIUS + t * RING_RADIUS * 2, 0, 0.35);
    mesh.current.visible = true;
  });
  return (
    <mesh ref={mesh} position={[0, 0, 0.35]} name="transfer-pulse">
      <sphereGeometry args={[0.07, 16, 16]} />
      <meshBasicMaterial color={palette.hybrid} toneMapped={false} />
    </mesh>
  );
}

function FailureSegment({
  palette,
  visual,
}: {
  readonly palette: ScenePalette;
  readonly visual: SceneVisual;
}) {
  if (!visual.failureSegment) return null;
  const onLocal = visual.localRing !== "dim";
  return (
    <mesh rotation={[onLocal ? 0.35 : -0.5, 0.2, 0]} position={[0, 0, 0.01]} name="failure-segment">
      <torusGeometry args={[RING_RADIUS, 0.03, 8, 32, Math.PI / 2.2]} />
      <meshBasicMaterial color={palette.danger} toneMapped={false} />
    </mesh>
  );
}

function SceneContents({
  visual,
  palette,
  animate,
}: {
  readonly visual: SceneVisual;
  readonly palette: ScenePalette;
  readonly animate: boolean;
}) {
  const group = useRef<THREE.Group | null>(null);
  useFrame((_, delta) => {
    if (!animate || group.current === null) return;
    group.current.rotation.z += delta * 0.04;
  });

  return (
    <group ref={group}>
      <ambientLight intensity={0.6} />
      <directionalLight position={[3, 4, 5]} intensity={1.1} />
      <Nucleus palette={palette} animate={animate} />
      <Ring
        rotation={[0.35, 0.2, 0]}
        color={palette.local}
        tone={visual.localRing}
        name="ring-local"
      />
      <Ring
        rotation={[-0.5, 0.9, 0.2]}
        color={palette.cloud}
        tone={visual.cloudRing}
        name="ring-cloud"
      />
      <Ring
        rotation={[0.1, 1.7, 0.5]}
        color={palette.hybrid}
        tone={visual.transferPulse ? "lit" : "dim"}
        name="ring-hybrid"
      />
      <NodeNetwork palette={palette} visual={visual} />
      <FailureSegment palette={palette} visual={visual} />
      {visual.transferPulse ? <TransferPulse palette={palette} animate={animate} /> : null}
    </group>
  );
}

export interface IdentitySceneProps {
  readonly visual: SceneVisual;
  readonly animate: boolean;
}

export default function IdentityScene({ visual, animate }: IdentitySceneProps) {
  const [palette, setPalette] = useState<ScenePalette>(FALLBACK_SCENE_PALETTE);

  // Tokens are only readable after mount. Observe theme/accent attributes so an
  // already-mounted scene recolors without reconstructing the WebGL context.
  useEffect(() => {
    const update = () => setPalette(readScenePalette());
    update();
    return observeScenePalette(update);
  }, []);

  return (
    <Canvas
      dpr={[1, 2]}
      frameloop={animate ? "always" : "demand"}
      camera={{ position: [0, 0, 6], fov: 45 }}
      gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
      style={{ touchAction: "pan-y" }}
      aria-hidden="true"
    >
      <SceneContents visual={visual} palette={palette} animate={animate} />
    </Canvas>
  );
}
