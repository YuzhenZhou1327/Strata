import { useEffect, useState, type ReactNode } from 'react'
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Briefcase, FolderOpen, Lightbulb, MessagesSquare, Settings, Settings2, Sparkles } from 'lucide-react'
import { AssistantPanel } from '@/components/AssistantPanel'
import { LogoMark } from '@/components/LogoMark'
import { OnboardingBanner } from '@/components/OnboardingBanner'
import { SettingsDialog, type SettingsGroup } from '@/components/SettingsDialog'
import { RepositoryContext } from '@/lib/repository'
import { useApiRepository } from '@/lib/useApiRepository'
import { defaultHomeFor, moduleForPath, restorePathFor, useWorkbench, WorkbenchProvider, type ModuleId } from '@/lib/workbench'
import HistoryPage from '@/pages/HistoryPage'
import InspirationsPage from '@/pages/InspirationsPage'
import JobsPage from '@/pages/JobsPage'
import MaterialsPage from '@/pages/MaterialsPage'
import QuestionsPage from '@/pages/QuestionsPage'
import { resetDemoState } from '@/demo/demoApi'

const isDemo = import.meta.env.VITE_DEMO_MODE === 'true'
const navItems: { to: string; label: string; icon: typeof Briefcase; desc: string; module: ModuleId; desktopOnly?: boolean }[] = [
  { to: '/materials', label: '项目库', icon: FolderOpen, desc: '记录项目经历，沉淀关键判断', module: 'materials' },
  { to: '/inspirations', label: '灵感库', icon: Lightbulb, desc: '随手记下准备中的想法与表达', module: 'inspirations', desktopOnly: true },
  { to: '/questions', label: '问题库', icon: MessagesSquare, desc: '维护面试问题、回答草稿与关联故事', module: 'questions' },
  { to: '/ai-settings', label: '历史对话', icon: Settings2, desc: '查看并继续历史会话', module: 'ai-settings' },
  { to: '/jobs', label: '岗位流', icon: Briefcase, desc: '查看推荐岗位，逐条标记反馈', module: 'jobs' },
]

function navLinkClass({ isActive }: { isActive: boolean }, extra = '') {
  return `relative flex h-11 items-center gap-2.5 rounded-md px-3 text-sm whitespace-nowrap transition-colors sm:h-9 ${extra} ${
    isActive
      ? 'bg-accent font-medium text-accent-foreground before:absolute before:top-2 before:bottom-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary before:content-[""]'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`
}

function Header({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { pathname } = useLocation()
  const { settings } = useWorkbench()
  const home = defaultHomeFor(settings)
  const current = navItems.find((item) => pathname.startsWith(item.to)) ?? navItems.find((item) => item.to === home) ?? navItems[0]
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b bg-background px-2 min-[380px]:gap-2 min-[380px]:px-3 sm:gap-3 sm:px-8">
      <h1 className="shrink-0 whitespace-nowrap text-lg font-semibold">{current?.label ?? 'Strata 跬步'}</h1>
      <span className="hidden text-sm text-muted-foreground sm:inline">{current?.desc ?? '长期职业资产积累与管理工作台'}</span>
      {isDemo && <span className="ml-auto inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
        公开 Demo · 虚构数据
        <button type="button" className="underline underline-offset-2" onClick={() => { resetDemoState(); window.location.reload() }}>重置</button>
      </span>}
      <button type="button" aria-label="AI 助手" className={`${isDemo ? 'ml-1' : 'ml-auto'} inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground`} onClick={() => window.dispatchEvent(new CustomEvent('strata:open-ai'))}>
        <Sparkles className="size-3.5" /><span className="hidden min-[380px]:inline">AI 助手</span>
      </button>
      <button type="button" className="shrink-0 rounded-md p-2 text-muted-foreground hover:bg-muted sm:hidden" aria-label="设置" onClick={onOpenSettings}><Settings className="size-4" /></button>
    </header>
  )
}

function ModuleRoute({ module, children }: { module: ModuleId; children: ReactNode }) {
  const { settings } = useWorkbench()
  return settings.modules[module] ? children : <Navigate to={defaultHomeFor(settings)} replace />
}

function HomeRedirect() {
  const { settings } = useWorkbench()
  return <Navigate to={restorePathFor(settings)} replace />
}

function PreferencesRedirect() {
  const { settings } = useWorkbench()
  return <Navigate to={settings.modules.jobs ? '/jobs?pref=open' : defaultHomeFor(settings)} replace />
}

function RouteMemory() {
  const location = useLocation()
  const { settings, rememberPath } = useWorkbench()
  useEffect(() => {
    const module = moduleForPath(location.pathname)
    if (module && settings.modules[module]) rememberPath(`${location.pathname}${location.search}`)
  }, [location.pathname, location.search, rememberPath, settings.modules])
  return null
}

function AppShell() {
  const { settings } = useWorkbench()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsInitialGroup, setSettingsInitialGroup] = useState<SettingsGroup>('workbench')
  const openSettings = (group: SettingsGroup = 'workbench') => {
    setSettingsInitialGroup(group)
    setSettingsOpen(true)
  }
  const visibleItems = navItems.filter((item) => settings.modules[item.module])
  // 其它面板（如 AI 助手的空状态）可以直接唤出设置对话框
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ group?: string } | null>).detail
      setSettingsInitialGroup(detail?.group === 'ai' ? 'ai' : 'workbench')
      setSettingsOpen(true)
    }
    window.addEventListener('strata:open-settings', open)
    return () => window.removeEventListener('strata:open-settings', open)
  }, [])
  return (
    <div className="flex min-h-screen bg-background">
      <RouteMemory />
      <aside className="strata-rail sticky top-0 hidden h-screen w-[232px] shrink-0 flex-col border-r bg-sidebar p-3 sm:flex">
        <div className="mb-4 px-3 pt-1"><LogoMark /><div className="mt-1 text-xs tracking-wider text-muted-foreground" style={{ fontFamily: '"Songti SC", SimSun, serif' }}>不积跬步，无以至千里。</div></div>
        <nav className="flex flex-col gap-0.5">{visibleItems.map((item) => <NavLink key={item.to} to={item.to} className={navLinkClass}><item.icon className="size-4" />{item.label}</NavLink>)}</nav>
        <button type="button" className="mt-auto flex h-10 items-center gap-2.5 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => openSettings('workbench')}><Settings className="size-4" />设置</button>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <nav className="grid gap-1 border-b bg-background p-2 sm:hidden" style={{ gridTemplateColumns: `repeat(${Math.max(1, visibleItems.filter((item) => !item.desktopOnly).length)}, minmax(0, 1fr))` }}>
          {visibleItems.filter((item) => !item.desktopOnly).map((item) => <NavLink key={item.to} to={item.to} className={(state) => navLinkClass(state, 'justify-center gap-1.5 px-2')}><item.icon className="size-4" />{item.label}</NavLink>)}
        </nav>
        <Header onOpenSettings={() => openSettings('workbench')} />
        {!isDemo && <OnboardingBanner onOpenSettings={() => openSettings('ai')} />}
        <main className="mx-auto w-full max-w-7xl flex-1 p-6 sm:p-8">
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/jobs" element={<ModuleRoute module="jobs"><JobsPage /></ModuleRoute>} />
            <Route path="/materials" element={<ModuleRoute module="materials"><MaterialsPage /></ModuleRoute>} />
            <Route path="/inspirations" element={<ModuleRoute module="inspirations"><InspirationsPage /></ModuleRoute>} />
            <Route path="/questions" element={<ModuleRoute module="questions"><QuestionsPage /></ModuleRoute>} />
            <Route path="/ai-settings" element={<ModuleRoute module="ai-settings"><HistoryPage /></ModuleRoute>} />
            <Route path="/history" element={<Navigate to="/ai-settings" replace />} />
            <Route path="/preferences" element={<PreferencesRedirect />} />
            <Route path="*" element={<Navigate to={defaultHomeFor(settings)} replace />} />
          </Routes>
        </main>
      </div>
      <AssistantPanel />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} initialGroup={settingsInitialGroup} />
    </div>
  )
}

export default function App() {
  const repository = useApiRepository()
  return (
    <RepositoryContext.Provider value={repository}>
      <WorkbenchProvider>
        <BrowserRouter><AppShell /></BrowserRouter>
      </WorkbenchProvider>
    </RepositoryContext.Provider>
  )
}
