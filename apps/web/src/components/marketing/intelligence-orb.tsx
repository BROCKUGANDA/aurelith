"use client";

import { useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Float, MeshDistortMaterial } from "@react-three/drei";
import type { Mesh } from "three";

function Core() {
  const mesh = useRef<Mesh | null>(null);

  useFrame((state) => {
    const node = mesh.current;
    if (node === null) return;
    node.rotation.y = state.clock.elapsedTime * 0.12;
    node.rotation.x = Math.sin(state.clock.elapsedTime * 0.18) * 0.08;
  });

  return (
    <Float speed={1.15} rotationIntensity={0.35} floatIntensity={1.05}>
      <mesh ref={mesh}>
        <icosahedronGeometry args={[1.35, 5]} />
        <MeshDistortMaterial
          color="#55E6E0"
          emissive="#528CFF"
          emissiveIntensity={0.32}
          roughness={0.16}
          metalness={0.42}
          distort={0.28}
          speed={1.4}
        />
      </mesh>
      <mesh scale={1.62}>
        <icosahedronGeometry args={[1.5, 1]} />
        <meshBasicMaterial color="#A68AFF" wireframe transparent opacity={0.14} />
      </mesh>
    </Float>
  );
}

/**
 * WebGL hero object. Loaded with `ssr: false` and wrapped in an error boundary by
 * the consuming page, so a device without WebGL degrades to a static gradient
 * instead of breaking the page.
 */
export function IntelligenceOrb() {
  return (
    <Canvas
      dpr={[1, 1.6]}
      camera={{ position: [0, 0, 4.6], fov: 42 }}
      gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
      style={{ pointerEvents: "none" }}
    >
      <ambientLight intensity={0.55} />
      <pointLight position={[3, 3, 4]} intensity={38} color="#55E6E0" />
      <pointLight position={[-4, -2, 2]} intensity={26} color="#A68AFF" />
      <Core />
    </Canvas>
  );
}
