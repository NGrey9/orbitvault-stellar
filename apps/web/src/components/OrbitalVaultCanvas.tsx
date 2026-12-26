import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RotateCcw, ShieldAlert, Sparkles } from 'lucide-react';
import { computeUsagePercent, formatXlm } from '../lib/format';
import type {
  AgentSessionView,
  OrbitalImpulse,
  ServiceCatalogItem,
  VaultSummary,
} from '../lib/types';

interface OrbitalVaultCanvasProps {
  vault: VaultSummary;
  sessions: AgentSessionView[];
  services: ServiceCatalogItem[];
  selectedAgentId: string;
  selectedServiceId: string;
  onSelectAgent: (agentId: string) => void;
  onSelectService: (serviceId: string) => void;
  impulse: OrbitalImpulse | null;
}

interface DynamicArcEffect {
  kind: 'payment' | 'escrow';
  startedAt: number;
  duration: number;
  curve1: THREE.QuadraticBezierCurve3;
  curve2: THREE.QuadraticBezierCurve3;
  tube1: THREE.Mesh<THREE.TubeGeometry, THREE.MeshBasicMaterial>;
  tube2: THREE.Mesh<THREE.TubeGeometry, THREE.MeshBasicMaterial>;
  particles: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  particleOffsets: Float32Array;
}

interface DeflectionSparkEffect {
  kind: 'blocked';
  startedAt: number;
  duration: number;
  bolt: THREE.Mesh<THREE.TubeGeometry, THREE.MeshBasicMaterial>;
  sparks: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  velocities: Float32Array;
  impactPoint: THREE.Vector3;
}

type ActiveEffect = DynamicArcEffect | DeflectionSparkEffect;

interface AgentRig {
  agentId: string;
  pivot: THREE.Group;
  satellite: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  beaconMat: THREE.MeshBasicMaterial;
  trackMat: THREE.MeshBasicMaterial;
  budgetArcMesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  reticleMesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  radius: number;
  speed: number;
  phase: number;
  lastRemainingBucket: number;
}

interface ServiceRig {
  serviceId: string;
  group: THREE.Group;
  spireMat: THREE.MeshStandardMaterial;
  haloMesh: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  beamMat: THREE.MeshBasicMaterial;
  position: THREE.Vector3;
}

function detectWebGLSupport(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    (typeof window.WebGLRenderingContext === 'undefined' &&
      typeof window.WebGL2RenderingContext === 'undefined')
  ) {
    return false;
  }
  try {
    const testCanvas = document.createElement('canvas');
    const gl =
      testCanvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      testCanvas.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    if (!gl) {
      return false;
    }
    const loseExt = gl.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const meshLike = obj as {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (meshLike.geometry) {
      meshLike.geometry.dispose();
    }
    if (meshLike.material) {
      if (Array.isArray(meshLike.material)) {
        for (const mat of meshLike.material) {
          mat.dispose();
        }
      } else {
        meshLike.material.dispose();
      }
    }
  });
}

function disposeEffect(scene: THREE.Scene, effect: ActiveEffect): void {
  if (effect.kind === 'blocked') {
    scene.remove(effect.bolt);
    scene.remove(effect.sparks);
    effect.bolt.geometry.dispose();
    effect.bolt.material.dispose();
    effect.sparks.geometry.dispose();
    effect.sparks.material.dispose();
  } else {
    scene.remove(effect.tube1);
    scene.remove(effect.tube2);
    scene.remove(effect.particles);
    effect.tube1.geometry.dispose();
    effect.tube1.material.dispose();
    effect.tube2.geometry.dispose();
    effect.tube2.material.dispose();
    effect.particles.geometry.dispose();
    effect.particles.material.dispose();
  }
}

const ORBIT_RADII = [2.65, 3.25, 3.85];
const ORBIT_INCLINATIONS_X = [0.24, -0.26, 0.16];
const ORBIT_INCLINATIONS_Z = [0.14, 0.18, -0.22];
const ORBIT_SPEEDS = [0.34, 0.26, 0.21];
const SERVICE_RING_RADIUS = 5.1;

function OrbitalSchematicFallback({
  vault,
  sessions,
  services,
  selectedAgentId,
  selectedServiceId,
  onSelectAgent,
  onSelectService,
  impulse,
}: OrbitalVaultCanvasProps) {
  const agentCoords = useMemo(
    () =>
      sessions.slice(0, 3).map((session, idx) => {
        const angle = -Math.PI / 2 + idx * ((Math.PI * 2) / Math.max(sessions.length, 3));
        const r = 82 + idx * 24;
        return {
          session,
          cx: 260 + Math.cos(angle) * r,
          cy: 180 + Math.sin(angle) * (r * 0.72),
          r,
        };
      }),
    [sessions],
  );

  const serviceCoords = useMemo(
    () =>
      services.slice(0, 3).map((service, idx) => {
        const angle = Math.PI / 6 + idx * ((Math.PI * 2) / Math.max(services.length, 3));
        return {
          service,
          cx: 260 + Math.cos(angle) * 188,
          cy: 180 + Math.sin(angle) * 132,
        };
      }),
    [services],
  );

  const activeAgentCoord =
    agentCoords.find((a) => a.session.agentId === (impulse?.agentId ?? selectedAgentId)) ??
    agentCoords[0];
  const activeServiceCoord =
    serviceCoords.find((s) => s.service.serviceId === (impulse?.serviceId ?? selectedServiceId)) ??
    serviceCoords[0];

  const coreStroke = vault.frozen ? '#ef4444' : '#38bdf8';
  const shieldVisible = impulse?.kind === 'blocked' || vault.frozen;

  return (
    <div className="orbital-svg-fallback" role="img" aria-label="OrbitVault 3D Orbital Telemetry Schematic">
      <svg viewBox="0 0 520 360" className="orbital-svg-scene">
        <defs>
          <radialGradient id="ov-core-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={coreStroke} stopOpacity="0.45" />
            <stop offset="100%" stopColor={coreStroke} stopOpacity="0" />
          </radialGradient>
        </defs>

        <ellipse cx="260" cy="180" rx="188" ry="132" fill="none" stroke="rgba(56,189,248,0.16)" strokeDasharray="4 6" />
        <ellipse cx="260" cy="180" rx="130" ry="94" fill="none" stroke="rgba(148,163,184,0.15)" />
        <ellipse cx="260" cy="180" rx="106" ry="76" fill="none" stroke="rgba(148,163,184,0.15)" />
        <ellipse cx="260" cy="180" rx="82" ry="59" fill="none" stroke="rgba(148,163,184,0.15)" />

        <circle cx="260" cy="180" r="64" fill="url(#ov-core-glow)" />

        {shieldVisible && (
          <polygon
            points="260,126 306,153 306,207 260,234 214,207 214,153"
            fill="rgba(239,68,68,0.12)"
            stroke="#ef4444"
            strokeWidth="2"
            strokeDasharray="6 3"
          />
        )}

        <polygon
          points="260,148 288,164 288,196 260,212 232,196 232,164"
          fill="#0c1322"
          stroke={coreStroke}
          strokeWidth="2.4"
        />
        <circle cx="260" cy="180" r="9" fill={coreStroke} />

        {impulse && activeAgentCoord && (
          <path
            d={
              impulse.kind === 'blocked'
                ? `M ${activeAgentCoord.cx} ${activeAgentCoord.cy} Q 260 140 260 180`
                : activeServiceCoord
                  ? `M ${activeAgentCoord.cx} ${activeAgentCoord.cy} Q 260 120 ${activeServiceCoord.cx} ${activeServiceCoord.cy}`
                  : ''
            }
            fill="none"
            stroke={
              impulse.kind === 'blocked'
                ? '#ef4444'
                : impulse.kind === 'escrow'
                  ? '#f59e0b'
                  : '#10b981'
            }
            strokeWidth="2.5"
            strokeDasharray="6 4"
          />
        )}

        {agentCoords.map(({ session, cx, cy }) => {
          const usedPct = computeUsagePercent(session.windowSpentStroops, session.windowCapStroops);
          const remainingPct = Math.max(0, 100 - usedPct);
          const circum = 2 * Math.PI * 16;
          const dashOffset = circum * (1 - remainingPct / 100);
          const selected = session.agentId === selectedAgentId;
          const color = session.revoked
            ? '#ef4444'
            : remainingPct < 20
              ? '#ef4444'
              : remainingPct < 50
                ? '#f59e0b'
                : '#10b981';

          return (
            <g
              key={session.agentId}
              className="svg-clickable"
              role="button"
              tabIndex={0}
              aria-label={`Select agent ${session.name}`}
              aria-pressed={selected}
              onClick={() => onSelectAgent(session.agentId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectAgent(session.agentId);
                }
              }}
            >
              <circle cx={cx} cy={cy} r="16" fill="rgba(12,19,34,0.9)" stroke="rgba(148,163,184,0.22)" strokeWidth="2.5" />
              <circle
                cx={cx}
                cy={cy}
                r="16"
                fill="none"
                stroke={color}
                strokeWidth="2.8"
                strokeDasharray={circum}
                strokeDashoffset={dashOffset}
                transform={`rotate(-90 ${cx} ${cy})`}
              />
              <circle cx={cx} cy={cy} r={selected ? 7 : 5} fill={selected ? '#38bdf8' : color} />
              <text x={cx} y={cy + 30} textAnchor="middle" fill="#cbd5e1" fontSize="10" fontFamily="monospace">
                {session.name}
              </text>
            </g>
          );
        })}

        {serviceCoords.map(({ service, cx, cy }) => {
          const selected = service.serviceId === selectedServiceId;
          return (
            <g
              key={service.serviceId}
              className="svg-clickable"
              role="button"
              tabIndex={0}
              aria-label={`Select service ${service.name}`}
              aria-pressed={selected}
              onClick={() => onSelectService(service.serviceId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectService(service.serviceId);
                }
              }}
            >
              <polygon
                points={`${cx},${cy - 12} ${cx + 12},${cy} ${cx},${cy + 12} ${cx - 12},${cy}`}
                fill={selected ? 'rgba(56,189,248,0.28)' : 'rgba(12,19,34,0.92)'}
                stroke={selected ? '#38bdf8' : '#64748b'}
                strokeWidth={selected ? '2.2' : '1.5'}
              />
              <text x={cx} y={cy + 25} textAnchor="middle" fill={selected ? '#38bdf8' : '#94a3b8'} fontSize="10" fontFamily="monospace">
                {service.name}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function OrbitalVaultCanvas(props: OrbitalVaultCanvasProps) {
  const {
    vault,
    sessions,
    services,
    selectedAgentId,
    selectedServiceId,
    onSelectAgent,
    onSelectService,
    impulse,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [webglReady, setWebglReady] = useState<boolean>(() => detectWebGLSupport());
  const [fpsDisplay, setFpsDisplay] = useState<number>(60);

  // Live mutable refs so the 60fps Three.js loop reads latest props without tearing down WebGL context
  const stateRef = useRef({
    frozen: vault.frozen,
    sessions,
    services,
    selectedAgentId,
    selectedServiceId,
  });
  stateRef.current = {
    frozen: vault.frozen,
    sessions,
    services,
    selectedAgentId,
    selectedServiceId,
  };

  const sceneApiRef = useRef<{
    triggerImpulse: (imp: OrbitalImpulse) => void;
    resetCamera: () => void;
  } | null>(null);

  const lastImpulseIdRef = useRef<number>(0);

  useEffect(() => {
    if (!webglReady || !containerRef.current) {
      return;
    }

    const container = containerRef.current;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglReady(false);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.domElement.className = 'orbital-webgl-canvas';
    renderer.domElement.setAttribute('aria-label', 'OrbitVault 3D WebGL Orbital Treasury');
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const initialWidth = Math.max(container.clientWidth, 320);
    const initialHeight = Math.max(container.clientHeight, 260);
    renderer.setSize(initialWidth, initialHeight, false);

    const camera = new THREE.PerspectiveCamera(44, initialWidth / initialHeight, 0.1, 120);
    const getBaseRadius = (w: number) => (w < 540 ? 15.8 : 13.8);
    const getLookAtY = (w: number) => (w < 540 ? -0.75 : -0.15);
    let currentLookAtY = getLookAtY(initialWidth);
    const sphericalTarget = { theta: 0.52, phi: 1.07, radius: getBaseRadius(initialWidth) };
    const sphericalCurrent = { ...sphericalTarget };
    const pointerParallax = { x: 0, y: 0 };

    // Lights
    const ambientLight = new THREE.AmbientLight(0x94a3b8, 0.62);
    scene.add(ambientLight);

    const coreLight = new THREE.PointLight(0x38bdf8, 2.5, 22);
    coreLight.position.set(0, 0, 0);
    scene.add(coreLight);

    const keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.15);
    keyLight.position.set(8, 12, 9);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.65);
    rimLight.position.set(-9, -4, -8);
    scene.add(rimLight);

    // Starfield
    const starCount = 420;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    const palette = [
      new THREE.Color(0x38bdf8),
      new THREE.Color(0xe2e8f0),
      new THREE.Color(0x94a3b8),
      new THREE.Color(0x10b981),
    ];
    for (let i = 0; i < starCount; i++) {
      const r = 16 + Math.random() * 20;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      const col = palette[i % palette.length];
      starColors[i * 3] = col.r;
      starColors[i * 3 + 1] = col.g;
      starColors[i * 3 + 2] = col.b;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
    const starMat = new THREE.PointsMaterial({
      size: 0.1,
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const starfield = new THREE.Points(starGeo, starMat);
    scene.add(starfield);

    // Polar telemetry deck rings
    const floorGroup = new THREE.Group();
    floorGroup.position.y = -1.85;
    for (const r of [2.4, 3.8, 5.15, 6.4]) {
      const ringGeo = new THREE.RingGeometry(r - 0.012, r + 0.012, 96);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: r === 5.15 ? 0.16 : 0.07,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.rotation.x = -Math.PI / 2;
      floorGroup.add(ringMesh);
    }
    scene.add(floorGroup);

    // Central Soroban Vault Core
    const vaultCoreGroup = new THREE.Group();
    scene.add(vaultCoreGroup);

    const coreGeo = new THREE.IcosahedronGeometry(0.95, 1);
    const coreMat = new THREE.MeshStandardMaterial({
      color: 0x075985,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.32,
      metalness: 0.52,
      roughness: 0.28,
      transparent: true,
      opacity: 0.88,
      flatShading: true,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    vaultCoreGroup.add(coreMesh);

    const coreEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(coreGeo),
      new THREE.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.55,
      }),
    );
    coreMesh.add(coreEdges);

    const innerShellGeo = new THREE.IcosahedronGeometry(1.22, 2);
    const innerShellMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.08,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerShell = new THREE.Mesh(innerShellGeo, innerShellMat);
    vaultCoreGroup.add(innerShell);

    const gimbal1Geo = new THREE.TorusGeometry(1.48, 0.016, 10, 72);
    const gimbal1Mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
    });
    const gimbal1 = new THREE.Mesh(gimbal1Geo, gimbal1Mat);
    gimbal1.rotation.x = Math.PI / 3;
    vaultCoreGroup.add(gimbal1);

    const gimbal2Geo = new THREE.TorusGeometry(1.64, 0.012, 10, 72);
    const gimbal2Mat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.35,
    });
    const gimbal2 = new THREE.Mesh(gimbal2Geo, gimbal2Mat);
    gimbal2.rotation.y = Math.PI / 3;
    gimbal2.rotation.x = -Math.PI / 4;
    vaultCoreGroup.add(gimbal2);

    // Geodesic Policy Shield (flares crimson on attack block)
    const shieldWireGeo = new THREE.IcosahedronGeometry(1.92, 1);
    const shieldWireMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.08,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shieldWire = new THREE.Mesh(shieldWireGeo, shieldWireMat);
    vaultCoreGroup.add(shieldWire);

    const shieldFillGeo = new THREE.IcosahedronGeometry(1.89, 1);
    const shieldFillMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const shieldFill = new THREE.Mesh(shieldFillGeo, shieldFillMat);
    vaultCoreGroup.add(shieldFill);

    const shockwaveGeo = new THREE.RingGeometry(1.72, 1.88, 64);
    const shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shockwaveRing = new THREE.Mesh(shockwaveGeo, shockwaveMat);
    shockwaveRing.rotation.x = Math.PI / 2;
    scene.add(shockwaveRing);

    // Outer service ring
    const outerRingGeo = new THREE.TorusGeometry(SERVICE_RING_RADIUS, 0.014, 10, 128);
    const outerRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.24,
    });
    const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
    outerRing.rotation.x = Math.PI / 2;
    scene.add(outerRing);

    // Build Agent Rigs
    const agentRigs: AgentRig[] = [];
    const initialSessions = stateRef.current.sessions;
    const slotCount = Math.max(initialSessions.length, 3);
    for (let i = 0; i < slotCount; i++) {
      const session = initialSessions[i];
      const radius = ORBIT_RADII[i % ORBIT_RADII.length];
      const pivot = new THREE.Group();
      pivot.rotation.x = ORBIT_INCLINATIONS_X[i % ORBIT_INCLINATIONS_X.length];
      pivot.rotation.z = ORBIT_INCLINATIONS_Z[i % ORBIT_INCLINATIONS_Z.length];
      scene.add(pivot);

      const trackGeo = new THREE.TorusGeometry(radius, 0.011, 8, 96);
      const trackMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.22,
      });
      const trackMesh = new THREE.Mesh(trackGeo, trackMat);
      trackMesh.rotation.x = Math.PI / 2;
      pivot.add(trackMesh);

      const satellite = new THREE.Group();
      pivot.add(satellite);

      const bodyGeo = new THREE.OctahedronGeometry(0.22, 0);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.5,
        metalness: 0.55,
        roughness: 0.25,
        flatShading: true,
      });
      const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
      satellite.add(bodyMesh);

      const wingGeo = new THREE.BoxGeometry(0.56, 0.025, 0.13);
      const wingMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        emissive: 0x0284c7,
        emissiveIntensity: 0.28,
        metalness: 0.8,
        roughness: 0.2,
      });
      const wingMesh = new THREE.Mesh(wingGeo, wingMat);
      satellite.add(wingMesh);

      const beaconGeo = new THREE.SphereGeometry(0.065, 10, 10);
      const beaconMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
      const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
      beaconMesh.position.y = 0.26;
      satellite.add(beaconMesh);

      // Budget Gauge background ring + dynamic arc mesh
      const bgRingGeo = new THREE.RingGeometry(0.34, 0.41, 36);
      const bgRingMat = new THREE.MeshBasicMaterial({
        color: 0x334155,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      const bgRing = new THREE.Mesh(bgRingGeo, bgRingMat);
      bgRing.rotation.x = -Math.PI / 2;
      satellite.add(bgRing);

      const arcGeo = new THREE.RingGeometry(0.34, 0.42, 36, 1, 0, Math.PI * 2);
      const arcMat = new THREE.MeshBasicMaterial({
        color: 0x10b981,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const budgetArcMesh = new THREE.Mesh(arcGeo, arcMat);
      budgetArcMesh.rotation.x = -Math.PI / 2;
      budgetArcMesh.position.y = 0.01;
      satellite.add(budgetArcMesh);

      const reticleGeo = new THREE.RingGeometry(0.49, 0.54, 6);
      const reticleMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const reticleMesh = new THREE.Mesh(reticleGeo, reticleMat);
      reticleMesh.rotation.x = -Math.PI / 2;
      satellite.add(reticleMesh);

      const initialPhase = (i * Math.PI * 2) / slotCount + 0.4;
      satellite.position.set(
        Math.cos(initialPhase) * radius,
        0,
        Math.sin(initialPhase) * radius,
      );
      satellite.rotation.y = -initialPhase;
      pivot.visible = Boolean(session);
      pivot.updateMatrixWorld(true);

      agentRigs.push({
        agentId: session?.agentId ?? `slot-${i}`,
        pivot,
        satellite,
        bodyMat,
        beaconMat,
        trackMat,
        budgetArcMesh,
        reticleMesh,
        radius,
        speed: ORBIT_SPEEDS[i % ORBIT_SPEEDS.length],
        phase: initialPhase,
        lastRemainingBucket: 100,
      });
    }

    // Build Service Beacons
    const serviceRigs: ServiceRig[] = [];
    const initialServices = stateRef.current.services;
    const svcCount = Math.max(initialServices.length, 3);
    for (let i = 0; i < svcCount; i++) {
      const svc = initialServices[i];
      const angle = (i * Math.PI * 2) / svcCount + Math.PI / 6;
      const pos = new THREE.Vector3(
        Math.cos(angle) * SERVICE_RING_RADIUS,
        0.05,
        Math.sin(angle) * SERVICE_RING_RADIUS,
      );

      const group = new THREE.Group();
      group.position.copy(pos);
      scene.add(group);

      const spireGeo = new THREE.OctahedronGeometry(0.28, 0);
      spireGeo.scale(0.85, 1.45, 0.85);
      const spireMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.42,
        metalness: 0.6,
        roughness: 0.22,
        flatShading: true,
      });
      const spireMesh = new THREE.Mesh(spireGeo, spireMat);
      group.add(spireMesh);

      const haloGeo = new THREE.TorusGeometry(0.44, 0.015, 8, 40);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.55,
      });
      const haloMesh = new THREE.Mesh(haloGeo, haloMat);
      haloMesh.rotation.x = Math.PI / 2;
      group.add(haloMesh);

      const beamGeo = new THREE.CylinderGeometry(0.018, 0.018, 1.05, 8);
      const beamMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const beamMesh = new THREE.Mesh(beamGeo, beamMat);
      beamMesh.position.y = -0.55;
      group.add(beamMesh);

      group.visible = Boolean(svc);

      serviceRigs.push({
        serviceId: svc?.serviceId ?? `svc-${i}`,
        group,
        spireMat,
        haloMesh,
        beamMat,
        position: pos,
      });
    }

    // Dynamic impulse effects & pulses
    const activeEffects: ActiveEffect[] = [];
    let shieldFlash = 0;
    const corePulseColor = new THREE.Color(0x38bdf8);
    let corePulseStrength = 0;

    const triggerImpulse = (imp: OrbitalImpulse) => {
      const now = performance.now() / 1000;
      const targetAgentId = imp.agentId ?? stateRef.current.selectedAgentId;
      const targetServiceId = imp.serviceId ?? stateRef.current.selectedServiceId;

      const agentRig =
        agentRigs.find((r) => r.agentId === targetAgentId) ?? agentRigs[0];
      const serviceRig =
        serviceRigs.find((r) => r.serviceId === targetServiceId) ?? serviceRigs[0];

      const startWorld = new THREE.Vector3();
      agentRig?.satellite.getWorldPosition(startWorld);
      if (startWorld.lengthSq() < 1e-6) {
        startWorld.set(agentRig?.radius ?? ORBIT_RADII[0], 0, 0);
      }

      if (imp.kind === 'blocked') {
        shieldFlash = 1.0;
        corePulseColor.setHex(0xef4444);
        corePulseStrength = 1.0;

        const dirToCore = startWorld.clone().normalize();
        const impactPoint = dirToCore.clone().multiplyScalar(1.92);
        const midPoint = startWorld.clone().lerp(impactPoint, 0.5);
        midPoint.y += 0.35;

        const boltCurve = new THREE.QuadraticBezierCurve3(startWorld, midPoint, impactPoint);
        const boltGeo = new THREE.TubeGeometry(boltCurve, 24, 0.036, 8, false);
        const boltMat = new THREE.MeshBasicMaterial({
          color: 0xef4444,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const bolt = new THREE.Mesh(boltGeo, boltMat);
        scene.add(bolt);

        const sparkCount = 42;
        const positions = new Float32Array(sparkCount * 3);
        const velocities = new Float32Array(sparkCount * 3);
        for (let i = 0; i < sparkCount; i++) {
          positions[i * 3] = impactPoint.x;
          positions[i * 3 + 1] = impactPoint.y;
          positions[i * 3 + 2] = impactPoint.z;

          const scatter = new THREE.Vector3(
            dirToCore.x + (Math.random() - 0.5) * 1.6,
            dirToCore.y + (Math.random() - 0.3) * 1.6,
            dirToCore.z + (Math.random() - 0.5) * 1.6,
          )
            .normalize()
            .multiplyScalar(1.8 + Math.random() * 2.8);

          velocities[i * 3] = scatter.x;
          velocities[i * 3 + 1] = scatter.y;
          velocities[i * 3 + 2] = scatter.z;
        }
        const sparkGeo = new THREE.BufferGeometry();
        sparkGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const sparkMat = new THREE.PointsMaterial({
          color: 0xf87171,
          size: 0.15,
          transparent: true,
          opacity: 1,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const sparks = new THREE.Points(sparkGeo, sparkMat);
        scene.add(sparks);

        activeEffects.push({
          kind: 'blocked',
          startedAt: now,
          duration: 1.75,
          bolt,
          sparks,
          velocities,
          impactPoint,
        });
        return;
      }

      // Payment or Escrow arc: Agent -> Vault Core -> Service Beacon
      const isEscrow = imp.kind === 'escrow';
      const primaryColor = isEscrow ? 0xf59e0b : 0x38bdf8;
      const settleColor = 0x10b981;
      corePulseColor.setHex(isEscrow ? 0xf59e0b : 0x10b981);
      corePulseStrength = 1.0;

      const corePos = new THREE.Vector3(0, 0, 0);
      const endWorld = serviceRig ? serviceRig.position.clone() : new THREE.Vector3(5, 0, 0);

      const ctrl1 = startWorld.clone().lerp(corePos, 0.5);
      ctrl1.y += 1.15;
      const ctrl2 = corePos.clone().lerp(endWorld, 0.5);
      ctrl2.y += 1.45;

      const curve1 = new THREE.QuadraticBezierCurve3(startWorld, ctrl1, corePos);
      const curve2 = new THREE.QuadraticBezierCurve3(corePos, ctrl2, endWorld);

      const tube1 = new THREE.Mesh(
        new THREE.TubeGeometry(curve1, 32, 0.032, 8, false),
        new THREE.MeshBasicMaterial({
          color: primaryColor,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      const tube2 = new THREE.Mesh(
        new THREE.TubeGeometry(curve2, 36, 0.036, 8, false),
        new THREE.MeshBasicMaterial({
          color: settleColor,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      scene.add(tube1);
      scene.add(tube2);

      const pCount = 34;
      const pPos = new Float32Array(pCount * 3);
      const pOffsets = new Float32Array(pCount);
      for (let i = 0; i < pCount; i++) {
        pOffsets[i] = i / pCount;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
      const pMat = new THREE.PointsMaterial({
        color: isEscrow ? 0xfbbf24 : 0x34d399,
        size: 0.16,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const particles = new THREE.Points(pGeo, pMat);
      scene.add(particles);

      activeEffects.push({
        kind: imp.kind,
        startedAt: now,
        duration: 2.25,
        curve1,
        curve2,
        tube1,
        tube2,
        particles,
        particleOffsets: pOffsets,
      });
    };

    sceneApiRef.current = {
      triggerImpulse,
      resetCamera: () => {
        const w = container.clientWidth || initialWidth;
        sphericalTarget.theta = 0.52;
        sphericalTarget.phi = 1.07;
        sphericalTarget.radius = getBaseRadius(w);
        currentLookAtY = getLookAtY(w);
      },
    };

    // Pointer drag-orbit + subtle hover parallax
    let isDragging = false;
    let lastPointerX = 0;
    let lastPointerY = 0;

    const handlePointerDown = (e: PointerEvent) => {
      isDragging = true;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
    };

    const handlePointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const rawX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
        const rawY = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
        pointerParallax.x = Math.max(-1, Math.min(1, rawX));
        pointerParallax.y = Math.max(-1, Math.min(1, rawY));
      }
      if (!isDragging) {
        return;
      }
      const dx = e.clientX - lastPointerX;
      const dy = e.clientY - lastPointerY;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      sphericalTarget.theta -= dx * 0.0065;
      sphericalTarget.phi = Math.max(0.45, Math.min(1.48, sphericalTarget.phi - dy * 0.0055));
    };

    const handlePointerUp = () => {
      isDragging = false;
    };

    let rafId = 0;

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      cancelAnimationFrame(rafId);
      setWebglReady(false);
    };

    const domEl = renderer.domElement;
    domEl.addEventListener('pointerdown', handlePointerDown);
    domEl.addEventListener('webglcontextlost', handleContextLost, false);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('blur', handlePointerUp);

    // Responsive ResizeObserver (guarded for environments lacking ResizeObserver)
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = Math.max(Math.floor(entry.contentRect.width), 280);
          const h = Math.max(Math.floor(entry.contentRect.height), 240);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h, false);
          currentLookAtY = getLookAtY(w);
          sphericalTarget.radius = getBaseRadius(w);
        }
      });
      resizeObserver.observe(container);
    }

    // Main 60fps animation loop
    let frameCount = 0;
    let fpsTimer = performance.now();
    let prevTime = performance.now() / 1000;
    const tempVec = new THREE.Vector3();
    const scratchCoreColor = new THREE.Color();

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const nowMs = performance.now();
      const now = nowMs / 1000;
      const dt = Math.min(0.05, Math.max(0.001, now - prevTime));
      prevTime = now;

      frameCount++;
      if (nowMs - fpsTimer >= 900) {
        const computed = Math.min(60, Math.round((frameCount * 1000) / (nowMs - fpsTimer)));
        setFpsDisplay(computed);
        frameCount = 0;
        fpsTimer = nowMs;
      }

      const live = stateRef.current;

      // Gentle camera drift + smooth damping
      if (!isDragging) {
        sphericalTarget.theta += dt * 0.04;
      }
      sphericalCurrent.theta +=
        (sphericalTarget.theta + pointerParallax.x * 0.14 - sphericalCurrent.theta) * 0.06;
      sphericalCurrent.phi +=
        (sphericalTarget.phi + pointerParallax.y * 0.08 - sphericalCurrent.phi) * 0.06;
      sphericalCurrent.radius += (sphericalTarget.radius - sphericalCurrent.radius) * 0.06;

      camera.position.set(
        sphericalCurrent.radius * Math.sin(sphericalCurrent.phi) * Math.sin(sphericalCurrent.theta),
        sphericalCurrent.radius * Math.cos(sphericalCurrent.phi),
        sphericalCurrent.radius * Math.sin(sphericalCurrent.phi) * Math.cos(sphericalCurrent.theta),
      );
      camera.lookAt(0, currentLookAtY, 0);

      // Rotate starfield subtly
      starfield.rotation.y += dt * 0.012;

      // Vault Core animation & color state
      coreMesh.rotation.y += dt * (live.frozen ? 0.12 : 0.42);
      coreMesh.rotation.x += dt * 0.18;
      innerShell.rotation.y -= dt * 0.25;
      gimbal1.rotation.z += dt * 0.45;
      gimbal2.rotation.y -= dt * 0.36;

      if (corePulseStrength > 0) {
        corePulseStrength = Math.max(0, corePulseStrength - dt * 0.85);
      }
      if (shieldFlash > 0) {
        shieldFlash = Math.max(0, shieldFlash - dt * 0.72);
      }

      const baseCoreHex = live.frozen ? 0xef4444 : 0x38bdf8;
      scratchCoreColor.setHex(baseCoreHex);
      if (corePulseStrength > 0) {
        scratchCoreColor.lerp(corePulseColor, corePulseStrength);
      }
      coreMat.emissive.copy(scratchCoreColor);
      coreMat.emissiveIntensity =
        (live.frozen ? 0.52 + Math.sin(now * 5.2) * 0.16 : 0.3 + Math.sin(now * 2.4) * 0.06) +
        corePulseStrength * 0.42;
      coreLight.color.copy(scratchCoreColor);
      innerShellMat.color.copy(scratchCoreColor);
      gimbal1Mat.color.copy(scratchCoreColor);

      const coreScale = 1 + corePulseStrength * 0.12 + Math.sin(now * 2.4) * 0.015;
      coreMesh.scale.setScalar(coreScale);

      // Policy Shield visual
      shieldWire.rotation.y -= dt * 0.18;
      if (shieldFlash > 0.01) {
        shieldWireMat.color.setHex(0xef4444);
        shieldWireMat.opacity = 0.18 + shieldFlash * 0.82;
        shieldFillMat.opacity = shieldFlash * 0.32;
        const sScale = 1 + (1 - shieldFlash) * 0.22;
        shieldWire.scale.setScalar(sScale);
        shieldFill.scale.setScalar(sScale);
        shockwaveMat.opacity = shieldFlash * 0.75;
        shockwaveRing.scale.setScalar(1 + (1 - shieldFlash) * 1.45);
      } else {
        shieldWireMat.color.setHex(live.frozen ? 0xef4444 : 0x38bdf8);
        shieldWireMat.opacity = live.frozen ? 0.32 + Math.sin(now * 4) * 0.1 : 0.07;
        shieldFillMat.opacity = live.frozen ? 0.07 : 0;
        shieldWire.scale.setScalar(1);
        shieldFill.scale.setScalar(1);
        shockwaveMat.opacity = 0;
      }

      // Sync & orbit Agent Satellites
      agentRigs.forEach((rig, idx) => {
        const session = live.sessions[idx];
        rig.pivot.visible = Boolean(session);
        if (!session) {
          return;
        }
        rig.agentId = session.agentId;
        const revoked = Boolean(session?.revoked);
        const speedFactor = revoked ? 0.18 : 1;
        rig.phase += dt * rig.speed * speedFactor;

        rig.satellite.position.set(
          Math.cos(rig.phase) * rig.radius,
          0,
          Math.sin(rig.phase) * rig.radius,
        );
        rig.satellite.rotation.y = -rig.phase;

        const usedPct = session
          ? computeUsagePercent(session.windowSpentStroops, session.windowCapStroops)
          : 0;
        const remainingPct = Math.max(0, 100 - usedPct);
        const bucket = Math.round(remainingPct / 2) * 2;

        if (bucket !== rig.lastRemainingBucket) {
          rig.lastRemainingBucket = bucket;
          const thetaLen = Math.max(0.08, (Math.max(2, remainingPct) / 100) * Math.PI * 2);
          rig.budgetArcMesh.geometry.dispose();
          rig.budgetArcMesh.geometry = new THREE.RingGeometry(0.34, 0.42, 36, 1, 0, thetaLen);
        }

        const isSelected = Boolean(session && session.agentId === live.selectedAgentId);
        if (revoked) {
          const pulse = 0.35 + Math.sin(now * 6) * 0.25;
          rig.bodyMat.color.setHex(0x7f1d1d);
          rig.bodyMat.emissive.setHex(0xef4444);
          rig.bodyMat.emissiveIntensity = pulse;
          rig.beaconMat.color.setHex(0xef4444);
          rig.budgetArcMesh.material.color.setHex(0xef4444);
          rig.trackMat.color.setHex(0xef4444);
          rig.trackMat.opacity = 0.28;
        } else {
          rig.bodyMat.color.setHex(isSelected ? 0x38bdf8 : 0x94a3b8);
          rig.bodyMat.emissive.setHex(isSelected ? 0x38bdf8 : 0x0284c7);
          rig.bodyMat.emissiveIntensity = isSelected ? 0.85 : 0.38;
          const budgetHex =
            remainingPct < 20 ? 0xef4444 : remainingPct < 50 ? 0xf59e0b : 0x10b981;
          rig.beaconMat.color.setHex(budgetHex);
          rig.budgetArcMesh.material.color.setHex(budgetHex);
          rig.trackMat.color.setHex(isSelected ? 0x38bdf8 : 0x475569);
          rig.trackMat.opacity = isSelected ? 0.48 : 0.2;
        }

        rig.reticleMesh.material.opacity = isSelected ? 0.78 : 0;
        rig.reticleMesh.rotation.z += dt * 1.1;
      });

      // Sync Service Beacons
      serviceRigs.forEach((rig, idx) => {
        const svc = live.services[idx];
        rig.group.visible = Boolean(svc);
        if (!svc) {
          return;
        }
        rig.serviceId = svc.serviceId;
        const isSelected = Boolean(svc && svc.serviceId === live.selectedServiceId);
        rig.group.position.y = 0.05 + Math.sin(now * 1.9 + idx * 2.1) * 0.09;
        rig.haloMesh.rotation.z += dt * (isSelected ? 1.4 : 0.55);
        rig.spireMat.emissive.setHex(isSelected ? 0x10b981 : 0x0284c7);
        rig.spireMat.emissiveIntensity = isSelected ? 0.92 : 0.36;
        rig.haloMesh.material.color.setHex(isSelected ? 0x10b981 : 0x38bdf8);
        rig.haloMesh.material.opacity = isSelected ? 0.9 : 0.38;
        rig.beamMat.opacity = isSelected ? 0.48 : 0.16;
        const targetScale = isSelected ? 1.18 : 0.96;
        rig.group.scale.lerp(tempVec.set(targetScale, targetScale, targetScale), 0.1);
      });

      // Update active payment arcs & shield sparks
      for (let i = activeEffects.length - 1; i >= 0; i--) {
        const eff = activeEffects[i];
        const progress = (now - eff.startedAt) / eff.duration;
        if (progress >= 1) {
          disposeEffect(scene, eff);
          activeEffects.splice(i, 1);
          continue;
        }

        if (eff.kind === 'blocked') {
          eff.bolt.material.opacity = Math.max(0, 1 - progress * 2.1);
          const posAttr = eff.sparks.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let j = 0; j < arr.length; j += 3) {
            arr[j] += eff.velocities[j] * dt;
            arr[j + 1] += eff.velocities[j + 1] * dt;
            arr[j + 2] += eff.velocities[j + 2] * dt;
            eff.velocities[j] *= 0.96;
            eff.velocities[j + 1] *= 0.96;
            eff.velocities[j + 2] *= 0.96;
          }
          posAttr.needsUpdate = true;
          eff.sparks.material.opacity = Math.max(0, 1 - progress);
        } else {
          const fade = progress < 0.72 ? 1 : (1 - progress) / 0.28;
          eff.tube1.material.opacity = 0.8 * fade;
          eff.tube2.material.opacity = (progress > 0.25 ? 0.85 : progress * 3.2) * fade;

          const posAttr = eff.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let j = 0; j < eff.particleOffsets.length; j++) {
            const u = (progress * 1.45 + eff.particleOffsets[j] * 0.55) % 1;
            const pt = u < 0.45
              ? eff.curve1.getPoint(u / 0.45, tempVec)
              : eff.curve2.getPoint((u - 0.45) / 0.55, tempVec);
            arr[j * 3] = pt.x;
            arr[j * 3 + 1] = pt.y;
            arr[j * 3 + 2] = pt.z;
          }
          posAttr.needsUpdate = true;
          eff.particles.material.opacity = fade;
        }
      }

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      sceneApiRef.current = null;
      resizeObserver?.disconnect();
      domEl.removeEventListener('pointerdown', handlePointerDown);
      domEl.removeEventListener('webglcontextlost', handleContextLost, false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('blur', handlePointerUp);

      for (const eff of activeEffects) {
        disposeEffect(scene, eff);
      }
      activeEffects.length = 0;

      disposeObjectTree(scene);
      const gl = renderer.getContext();
      renderer.dispose();
      if (gl && !gl.isContextLost()) {
        renderer.forceContextLoss();
      }
      domEl.remove();
    };
  }, [webglReady]);

  // Fire 3D arc / shield deflection whenever a new impulse arrives
  useEffect(() => {
    if (!impulse || impulse.id === lastImpulseIdRef.current) {
      return;
    }
    lastImpulseIdRef.current = impulse.id;
    sceneApiRef.current?.triggerImpulse(impulse);
  }, [impulse]);

  return (
    <section className="orbital-stage" aria-label="3D Orbital Treasury Viewport">
      <div className="orbital-hud-top">
        <div className="orbital-hud-title">
          <span className={`live-dot ${vault.frozen ? 'dot-crimson' : 'dot-cyan'}`} />
          <span>ORBITAL TREASURY TELEMETRY</span>
          <span className="hud-chip mono">
            {webglReady ? `${fpsDisplay} FPS WebGL` : 'Orbital SVG Schematic'}
          </span>
        </div>

        <div className="orbital-hud-actions">
          <div className="orbital-legend" aria-hidden="true">
            <span className="legend-item">
              <i className="swatch swatch-cyan" /> Vault Core
            </span>
            <span className="legend-item">
              <i className="swatch swatch-emerald" /> Agent Budget
            </span>
            <span className="legend-item">
              <i className="swatch swatch-amber" /> Escrow
            </span>
            <span className="legend-item">
              <i className="swatch swatch-crimson" /> Policy Shield
            </span>
          </div>

          {webglReady && (
            <button
              type="button"
              className="btn-ghost-xs"
              onClick={() => sceneApiRef.current?.resetCamera()}
              title="Reset 3D camera orbit"
            >
              <RotateCcw size={13} />
              <span>Reset Orbit</span>
            </button>
          )}
        </div>
      </div>

      <div ref={containerRef} className="orbital-canvas-mount">
        {!webglReady && <OrbitalSchematicFallback {...props} />}
      </div>

      {vault.frozen && (
        <div className="orbital-frozen-overlay" role="status">
          <ShieldAlert size={16} />
          <span>VAULT CORE FROZEN — ALL OUTBOUND AGENT TRANSFERS BLOCKED (#3)</span>
        </div>
      )}

      {impulse && (
        <div className={`orbital-impulse-pill impulse-${impulse.kind}`} role="status">
          <Sparkles size={14} />
          <strong>{impulse.label}</strong>
          {impulse.detail && <span className="mono">{impulse.detail}</span>}
        </div>
      )}

      <div className="orbital-hud-bottom">
        <div className="hud-entity-strip" aria-label="Orbiting AI Agent Satellites">
          {sessions.map((session) => {
            const pctUsed = computeUsagePercent(
              session.windowSpentStroops,
              session.windowCapStroops,
            );
            const selected = session.agentId === selectedAgentId;
            return (
              <button
                key={session.agentId}
                type="button"
                aria-pressed={selected}
                className={`hud-pill ${selected ? 'hud-pill-active' : ''} ${
                  session.revoked ? 'hud-pill-revoked' : ''
                }`}
                onClick={() => onSelectAgent(session.agentId)}
              >
                <span className="hud-pill-name">{session.name}</span>
                <span className="hud-pill-meta mono">
                  {session.revoked
                    ? 'REVOKED'
                    : `${Math.round(100 - pctUsed)}% left`}
                </span>
              </button>
            );
          })}
        </div>

        <div className="hud-entity-strip" aria-label="Allowlisted x402 Service Beacons">
          {services.map((svc) => {
            const selected = svc.serviceId === selectedServiceId;
            return (
              <button
                key={svc.serviceId}
                type="button"
                aria-pressed={selected}
                className={`hud-pill hud-pill-service ${selected ? 'hud-pill-active' : ''}`}
                onClick={() => onSelectService(svc.serviceId)}
              >
                <span className="hud-pill-name">{svc.name}</span>
                <span className="hud-pill-meta mono">{formatXlm(svc.priceStroops)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
