import { EffectComposer, Bloom, Vignette, SMAA } from '@react-three/postprocessing'

/** 后处理：泛光（只作用于发光体）+ 暗角 + SMAA 抗锯齿 */
export default function Effects() {
  return (
    <EffectComposer multisampling={0}>
      {/* 阈值抬高到发光体区间：天空与地面不再被泛光糊白 */}
      <Bloom intensity={0.65} luminanceThreshold={0.5} luminanceSmoothing={0.22} mipmapBlur />
      <Vignette eskil={false} offset={0.24} darkness={0.62} />
      <SMAA />
    </EffectComposer>
  )
}
