import * as THREE from 'three'
import { Stars, Clouds, Cloud } from '@react-three/drei'
import GradientSky from './GradientSky'

/** drei 默认云纹理走 CDN，离线会挂起整个 Suspense —— 使用本地生成的纹理 */
const CLOUD_TEXTURE = `${import.meta.env.BASE_URL}textures/cloud.png`

/** 主光位置：与天空太阳同向的低仰角黄昏光（≈15°） */
const SUN_POSITION: [number, number, number] = [-60, 36, -120]

/** 黄昏星云天空、光照、远处「数学之星」与脚下云海 */
export default function SkyEnvironment() {
  return (
    <>
      {/* 雾色与地平线冷紫一致：远景融入黄昏，而不是糊成灰白 */}
      <fogExp2 attach="fog" args={['#42204f', 0.0042]} />

      {/* 自定义黄昏穹顶：任何朝向、任何太阳位置都不会白屏 */}
      <GradientSky />
      <Stars radius={300} depth={70} count={5200} factor={6} saturation={0.6} fade speed={0.6} />

      {/* 环境光压低：保留阴影对比，避免地面被冲成一片灰 */}
      <ambientLight intensity={0.26} color="#7f88c9" />
      <hemisphereLight args={['#4a3a7a', '#150b26', 0.4]} />
      {/* 主光源：唯一投影灯，低角度暖阳拉长阴影 */}
      <directionalLight
        position={SUN_POSITION}
        intensity={1.7}
        color="#ffc078"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-85}
        shadow-camera-right={85}
        shadow-camera-top={85}
        shadow-camera-bottom={-85}
        shadow-camera-near={40}
        shadow-camera-far={320}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
      {/* 冷色补光：来自背光侧，避免阴影死黑 */}
      <directionalLight position={[80, 45, 110]} intensity={0.4} color="#5fc8ff" />

      {/* 远处的「数学之星」与它的光环（天顶附近，不挡主视线） */}
      <group position={[180, 130, -220]}>
        <mesh>
          <sphereGeometry args={[16, 32, 32]} />
          <meshBasicMaterial color="#ffe0ae" toneMapped={false} />
        </mesh>
        {/* 柔和光晕 */}
        <mesh>
          <sphereGeometry args={[26, 24, 24]} />
          <meshBasicMaterial
            color="#ffbe7a"
            transparent
            opacity={0.22}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
            toneMapped={false}
          />
        </mesh>
        <mesh rotation={[Math.PI / 2.5, 0.4, 0]}>
          <torusGeometry args={[32, 1.3, 12, 90]} />
          <meshBasicMaterial color="#f0abfc" transparent opacity={0.7} toneMapped={false} />
        </mesh>
      </group>

      {/* 脚下云海 */}
      <Clouds material={THREE.MeshBasicMaterial} limit={300} texture={CLOUD_TEXTURE}>
        <Cloud
          seed={7}
          segments={36}
          bounds={[70, 10, 70]}
          volume={90}
          position={[0, -30, 0]}
          color="#8f7fc8"
          opacity={0.35}
          speed={0.1}
        />
        <Cloud
          seed={21}
          segments={28}
          bounds={[50, 8, 50]}
          volume={70}
          position={[60, -38, -40]}
          color="#7486bc"
          opacity={0.3}
          speed={0.14}
        />
        <Cloud
          seed={33}
          segments={28}
          bounds={[50, 8, 50]}
          volume={70}
          position={[-70, -36, 50]}
          color="#9a86d6"
          opacity={0.3}
          speed={0.12}
        />
      </Clouds>
    </>
  )
}
