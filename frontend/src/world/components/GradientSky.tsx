import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * 黄昏星云天空穹顶。
 *
 * 取代 drei <Sky>：drei 的大气散射模型在太阳仰角偏高时会输出接近纯白的天空，
 * 这里改为固定渐变「深紫天顶 → 紫罗兰 → 品红 → 地平线暖橙」，
 * 任何相机朝向都不会出现大面积纯白。
 *
 * 着色器直接输出线性色（不经过 tone mapping / 色彩空间转换），
 * 由 EffectComposer 的最终 pass 统一转成 sRGB，所以「写的颜色 = 看到的颜色」。
 */

const ZENITH = '#190c33'
const UPPER = '#34185a'
const MID = '#6b2660'
const HORIZON_WARM = '#ef7f45'
const HORIZON_COOL = '#47225e'
const BELOW = '#1d0e2c'
const SUN_COLOR = '#ffb066'

/** 太阳方向：低仰角（≈15°）的黄昏阳光，主光源与之同向 */
export const SUN_DIRECTION = new THREE.Vector3(-60, 36, -120).normalize()

const vertexShader = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const fragmentShader = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uUpper;
uniform vec3 uMid;
uniform vec3 uHorizonWarm;
uniform vec3 uHorizonCool;
uniform vec3 uBelow;
uniform vec3 uSunColor;
uniform vec3 uSunDirection;
varying vec3 vDir;

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;

  // 地平线：朝向太阳一侧偏暖橙，背向太阳一侧偏冷紫
  vec3 flatDir = normalize(vec3(dir.x, 0.0, dir.z) + vec3(1e-5, 0.0, 0.0));
  vec3 sunFlat = normalize(vec3(uSunDirection.x, 0.0, uSunDirection.z));
  float az = clamp(dot(flatDir, sunFlat), 0.0, 1.0);
  vec3 horizon = mix(uHorizonCool, uHorizonWarm, pow(az, 1.6));

  vec3 color;
  if (h >= 0.0) {
    float t = pow(clamp(h, 0.0, 1.0), 0.75);
    color = mix(horizon, uMid, smoothstep(0.0, 0.26, t));
    color = mix(color, uUpper, smoothstep(0.18, 0.62, t));
    color = mix(color, uZenith, smoothstep(0.56, 1.0, t));
  } else {
    color = mix(horizon, uBelow, smoothstep(0.0, 0.3, -h));
  }

  // 低垂暖阳：小圆盘 + 两层柔和光晕（刻意不推成纯白）
  float sunAmount = max(dot(dir, normalize(uSunDirection)), 0.0);
  float halo = pow(sunAmount, 40.0) * 0.45 + pow(sunAmount, 6.0) * 0.16;
  float disk = smoothstep(0.99972, 0.9999, sunAmount);
  color += uSunColor * halo;
  color = mix(color, uSunColor * 1.15, disk * 0.85);

  gl_FragColor = vec4(color, 1.0);
}
`

/** 大球穹顶：跟随相机，始终包住视野 */
export default function GradientSky({ radius = 900 }: { radius?: number }) {
  const meshRef = useRef<THREE.Mesh>(null)
  const uniforms = useMemo(
    () => ({
      uZenith: { value: new THREE.Color(ZENITH) },
      uUpper: { value: new THREE.Color(UPPER) },
      uMid: { value: new THREE.Color(MID) },
      uHorizonWarm: { value: new THREE.Color(HORIZON_WARM) },
      uHorizonCool: { value: new THREE.Color(HORIZON_COOL) },
      uBelow: { value: new THREE.Color(BELOW) },
      uSunColor: { value: new THREE.Color(SUN_COLOR) },
      uSunDirection: { value: SUN_DIRECTION.clone() },
    }),
    []
  )

  useFrame(({ camera }) => {
    if (meshRef.current) meshRef.current.position.copy(camera.position)
  })

  return (
    <mesh ref={meshRef} renderOrder={-1000} frustumCulled={false}>
      <sphereGeometry args={[radius, 48, 32]} />
      <shaderMaterial
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        uniforms={uniforms}
        side={THREE.BackSide}
        depthWrite={false}
        depthTest={false}
        fog={false}
      />
    </mesh>
  )
}
