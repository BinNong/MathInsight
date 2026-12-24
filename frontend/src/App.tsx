import { Suspense, lazy, useEffect, type ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom'
import LoadingState from './components/LoadingState'
import AppErrorBoundary from './components/AppErrorBoundary'
import RouteState from './components/RouteState'
import UserBadge from './components/UserBadge'
import CommandPalette from './components/CommandPalette'
import { getModuleByPath, getSubjectById } from './data/subjects'
import { useLearningProgress } from './hooks/useLearningProgress'
import { useAuthStore } from './stores/authStore'
import { pullAndMerge, schedulePush } from './services/progressSync'
import { useMasteryStore } from './world2d/store'
import { useReviewStore } from './stores/reviewStore'
import { useStudyLogStore } from './stores/studyLogStore'
import { authApi } from './services/api'

const AuthPage = lazy(() => import('./pages/AuthPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))
const PracticePage = lazy(() => import('./pages/PracticePage'))
const ClassroomPage = lazy(() => import('./pages/ClassroomPage'))

const Home = lazy(() => import('./pages/Home'))
const SubjectPage = lazy(() => import('./pages/SubjectPage'))
const EpsilonDeltaLimit = lazy(() => import('./pages/EpsilonDeltaLimit'))
const SequenceLimit = lazy(() => import('./pages/SequenceLimit'))
const DerivativeTangent = lazy(() => import('./pages/DerivativeTangent'))
const MatrixTransform = lazy(() => import('./pages/MatrixTransform'))
const ProbabilitySim = lazy(() => import('./pages/ProbabilitySim'))
const CentralLimitTheorem = lazy(() => import('./pages/CentralLimitTheorem'))
const ProbabilityDistributions = lazy(() => import('./pages/ProbabilityDistributions'))
const TaylorSeries = lazy(() => import('./pages/TaylorSeries'))
const RiemannIntegral = lazy(() => import('./pages/RiemannIntegral'))
const IntegralApplications = lazy(() => import('./pages/IntegralApplications'))
const MultivariateFunction = lazy(() => import('./pages/MultivariateFunction'))
const VectorFieldLineIntegrals = lazy(() => import('./pages/VectorFieldLineIntegrals'))
const VectorField3D = lazy(() => import('./pages/VectorField3D'))
const SurfaceIntegrals = lazy(() => import('./pages/SurfaceIntegrals'))
const GaussTheorem = lazy(() => import('./pages/GaussTheorem'))
const DirectionField = lazy(() => import('./pages/DirectionField'))
const Eigenvalues = lazy(() => import('./pages/Eigenvalues'))
const LinearSystems = lazy(() => import('./pages/LinearSystems'))
const HypothesisTesting = lazy(() => import('./pages/HypothesisTesting'))
const BayesTheorem = lazy(() => import('./pages/BayesTheorem'))
const ManimAnimation = lazy(() => import('./pages/ManimAnimation'))
const MathSolver = lazy(() => import('./pages/MathSolver'))
const KnowledgeMap = lazy(() => import('./pages/KnowledgeMap'))
const Hotspots = lazy(() => import('./pages/Hotspots'))
const HotspotDetail = lazy(() => import('./pages/HotspotDetail'))
const WorldPage = lazy(() => import('./world/WorldPage'))
const World2DPage = lazy(() => import('./world2d/World2DPage'))
const RegressionAnova = lazy(() => import('./pages/RegressionAnova'))
const SecondOrderOde = lazy(() => import('./pages/SecondOrderOde'))
const Covariance = lazy(() => import('./pages/Covariance'))
const Diagonalization = lazy(() => import('./pages/Diagonalization'))
const Orthogonality = lazy(() => import('./pages/Orthogonality'))
const Curvature = lazy(() => import('./pages/Curvature'))
const FourierSeries = lazy(() => import('./pages/FourierSeries'))
const MarkovChain = lazy(() => import('./pages/MarkovChain'))
const ConfidenceInterval = lazy(() => import('./pages/ConfidenceInterval'))
const Svd = lazy(() => import('./pages/Svd'))
// 预备知识
const BasicFunctions = lazy(() => import('./pages/BasicFunctions'))
const Trigonometry = lazy(() => import('./pages/Trigonometry'))
const ExpLog = lazy(() => import('./pages/ExpLog'))
const Sequences = lazy(() => import('./pages/Sequences'))

function RouteEffects() {
  const { pathname } = useLocation()
  const { recordRecent } = useLearningProgress()
  const learningModule = getModuleByPath(pathname)

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
    const subject = pathname.startsWith('/subject/')
      ? getSubjectById(pathname.split('/').pop())
      : undefined
    const title =
      pathname === '/'
        ? '学习工作台'
        : pathname === '/login'
          ? '登录'
          : pathname === '/register'
            ? '注册'
            : pathname === '/admin'
              ? '管理后台'
              : pathname === '/practice'
                ? '题库练习'
                : pathname === '/classroom' || pathname.startsWith('/classroom/')
                  ? '班级教学'
                  : (learningModule?.topicName ??
                    learningModule?.name ??
                    subject?.name ??
                    '页面未找到')
    document.title = `${title} | MathInsight`
  }, [pathname, learningModule])

  useEffect(() => {
    if (learningModule) recordRecent(learningModule.id)
  }, [learningModule, recordRecent])

  return null
}

function RequireAuth({ children }: { children: ReactNode }) {
  const token = useAuthStore((s) => s.token)
  const location = useLocation()
  if (!token) {
    return (
      <Navigate
        to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`}
        replace
      />
    )
  }
  return <>{children}</>
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user)
  const location = useLocation()
  if (!user?.is_admin) {
    return <Navigate to={`/?next=${encodeURIComponent(location.pathname)}`} replace />
  }
  return <>{children}</>
}

function AppRoutes() {
  const location = useLocation()
  const token = useAuthStore((s) => s.token)
  const setUser = useAuthStore((s) => s.setUser)

  // 以服务端为准刷新登录态，避免本地缓存的角色信息过期
  useEffect(() => {
    if (!token) return
    let cancelled = false
    authApi
      .me()
      .then((user) => {
        if (!cancelled) setUser(user)
      })
      .catch(() => {
        /* 拦截器已处理失效登录态 */
      })
    return () => {
      cancelled = true
    }
  }, [token, setUser])

  // 云端进度：有令牌即拉取合并；本地数据变更时防抖上报
  useEffect(() => {
    if (!token) return
    pullAndMerge().catch(() => {})
    const unsub = useMasteryStore.subscribe(() => schedulePush())
    const unsubReview = useReviewStore.subscribe(() => schedulePush())
    const unsubStudyLog = useStudyLogStore.subscribe(() => schedulePush())
    const onProgressChanged = () => schedulePush()
    window.addEventListener('mathinsight:progress-changed', onProgressChanged)
    return () => {
      unsub()
      unsubReview()
      unsubStudyLog()
      window.removeEventListener('mathinsight:progress-changed', onProgressChanged)
    }
  }, [token])

  const isAuthPage = location.pathname === '/login' || location.pathname === '/register'

  return (
    <div className="app-container">
      <RouteEffects />
      {!isAuthPage && <UserBadge />}
      {!isAuthPage && <CommandPalette />}
      <AppErrorBoundary key={location.pathname}>
        <Suspense fallback={<LoadingState text="页面加载中..." />}>
          <Routes location={location}>
            {/* 公开路由：登录与注册 */}
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/register" element={<AuthPage mode="register" />} />

            {/* 受保护路由：需登录 */}
            <Route
              element={
                <RequireAuth>
                  <Outlet />
                </RequireAuth>
              }
            >
              <Route path="/" element={<Home />} />
              <Route path="/subject/:subjectId" element={<SubjectPage />} />
              <Route path="/limit" element={<EpsilonDeltaLimit />} />
              <Route path="/sequence-limit" element={<SequenceLimit />} />
              <Route path="/derivative" element={<DerivativeTangent />} />
              <Route path="/taylor" element={<TaylorSeries />} />
              <Route path="/matrix" element={<MatrixTransform />} />
              <Route path="/probability" element={<ProbabilitySim />} />
              <Route path="/clt" element={<CentralLimitTheorem />} />
              <Route path="/distributions" element={<ProbabilityDistributions />} />
              <Route path="/integration" element={<RiemannIntegral />} />
              <Route path="/integral-applications" element={<IntegralApplications />} />
              <Route path="/multivariate" element={<MultivariateFunction />} />
              <Route path="/vector-field" element={<VectorFieldLineIntegrals />} />
              <Route path="/vector-field-3d" element={<VectorField3D />} />
              <Route path="/surface-integral" element={<SurfaceIntegrals />} />
              <Route path="/gauss-theorem" element={<GaussTheorem />} />
              <Route path="/direction-field" element={<DirectionField />} />
              <Route path="/eigenvalues" element={<Eigenvalues />} />
              <Route path="/linear-systems" element={<LinearSystems />} />
              <Route path="/hypothesis-test" element={<HypothesisTesting />} />
              <Route path="/bayes" element={<BayesTheorem />} />
              <Route path="/regression-anova" element={<RegressionAnova />} />
              <Route path="/second-order-ode" element={<SecondOrderOde />} />
              <Route path="/covariance" element={<Covariance />} />
              <Route path="/diagonalization" element={<Diagonalization />} />
              <Route path="/orthogonality" element={<Orthogonality />} />
              <Route path="/curvature" element={<Curvature />} />
              <Route path="/fourier-series" element={<FourierSeries />} />
              <Route path="/markov-chain" element={<MarkovChain />} />
              <Route path="/confidence-interval" element={<ConfidenceInterval />} />
              <Route path="/svd" element={<Svd />} />
              {/* 预备知识 */}
              <Route path="/basic-functions" element={<BasicFunctions />} />
              <Route path="/trigonometry" element={<Trigonometry />} />
              <Route path="/exp-log" element={<ExpLog />} />
              <Route path="/sequences" element={<Sequences />} />
              <Route path="/manim" element={<ManimAnimation />} />
              <Route path="/solver" element={<MathSolver />} />
              <Route path="/knowledge-map" element={<KnowledgeMap />} />
              <Route path="/hotspots" element={<Hotspots />} />
              <Route path="/hotspots/:id" element={<HotspotDetail />} />
              <Route path="/practice" element={<PracticePage />} />
              <Route path="/classroom" element={<ClassroomPage />} />
              <Route path="/classroom/:classId" element={<ClassroomPage />} />
              <Route
                path="/admin"
                element={
                  <RequireAdmin>
                    <AdminPage />
                  </RequireAdmin>
                }
              />
              <Route path="/world" element={<WorldPage />} />
              <Route path="/world-2d" element={<World2DPage />} />
              <Route
                path="*"
                element={
                  <RouteState
                    code="404"
                    title="这条学习路径不存在"
                    description="链接可能已失效或输入有误。返回学习工作台，可以通过搜索重新找到需要的实验或工具。"
                  />
                }
              />
            </Route>
          </Routes>
        </Suspense>
      </AppErrorBoundary>
    </div>
  )
}

function App() {
  return (
    <BrowserRouter basename="/mathinsight">
      <AppRoutes />
    </BrowserRouter>
  )
}

export default App
