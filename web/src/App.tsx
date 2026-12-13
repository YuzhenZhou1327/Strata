import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Briefcase, FolderOpen, History, Lightbulb, MessagesSquare, Sparkles } from 'lucide-react'
import { AssistantPanel } from '@/components/AssistantPanel'
import { LogoMark } from '@/components/LogoMark'
import { RepositoryContext } from '@/lib/repository'
import { useApiRepository } from '@/lib/useApiRepository'
import HistoryPage from '@/pages/HistoryPage'
import InspirationsPage from '@/pages/InspirationsPage'
import JobsPage from '@/pages/JobsPage'
import MaterialsPage from '@/pages/MaterialsPage'
import QuestionsPage from '@/pages/QuestionsPage'
import { resetDemoState } from '@/demo/demoApi'

const isDemo = import.meta.env.VITE_DEMO_MODE !== 'false'
const navItems = [
  { to: '/materials', label: '项目库', icon: FolderOpen, desc: '记录项目经历，沉淀关键判断' },
  { to: '/inspirations', label: '灵感库', icon: Lightbulb, desc: '随手记下准备中的想法与表达', desktopOnly: true },
  { to: '/questions', label: '问题库', icon: MessagesSquare, desc: '维护面试问题、回答草稿与关联故事' },
  { to: '/history', label: '历史对话', icon: History, desc: '查看并继续历史会话' },
  { to: '/jobs', label: '岗位流', icon: Briefcase, desc: '查看推荐岗位，逐条标记反馈' },
]

function navLinkClass({ isActive }: { isActive: boolean }, extra = '') {
  return `relative flex h-11 items-center gap-2.5 rounded-md px-3 text-sm whitespace-nowrap transition-colors sm:h-9 ${extra} ${
    isActive
      ? 'bg-accent font-medium text-accent-foreground before:absolute before:top-2 before:bottom-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary before:content-[""]'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`
}

function Header() {
  const { pathname } = useLocation()
  const current = navItems.find((item) => pathname.startsWith(item.to)) ?? navItems[0]
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 sm:gap-3 sm:px-8">
      <h1 className="shrink-0 whitespace-nowrap text-lg font-semibold">{current.label}</h1>
      <span className="hidden text-sm text-muted-foreground sm:inline">{current.desc}</span>
      {isDemo && <span className="ml-auto inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
        公开 Demo · 虚构数据
        <button type="button" className="underline underline-offset-2" onClick={() => { resetDemoState(); window.location.reload() }}>重置</button>
      </span>}
      <button type="button" className={`${isDemo ? 'ml-1' : 'ml-auto'} inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground`} onClick={() => window.dispatchEvent(new CustomEvent('nextcareer:open-ai'))}>
        <Sparkles className="size-3.5" />AI 助手
      </button>
    </header>
  )
}

function AppShell() {
  return (
    <div className="flex min-h-screen bg-background">
      <aside className="strata-rail sticky top-0 hidden h-screen w-[232px] shrink-0 flex-col border-r bg-sidebar p-3 sm:flex">
        <div className="mb-4 px-3 pt-1"><LogoMark /><div className="mt-1 text-xs tracking-wider text-muted-foreground" style={{ fontFamily: '"Songti SC", SimSun, serif' }}>不积跬步，无以至千里。</div></div>
        <nav className="flex flex-col gap-0.5">{navItems.map((item) => <NavLink key={item.to} to={item.to} className={navLinkClass}><item.icon className="size-4" />{item.label}</NavLink>)}</nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <nav className="grid grid-cols-4 gap-1 border-b bg-background p-2 sm:hidden">
          {navItems.filter((item) => !item.desktopOnly).map((item) => <NavLink key={item.to} to={item.to} className={(state) => navLinkClass(state, 'justify-center gap-1.5 px-2')}><item.icon className="size-4" />{item.label}</NavLink>)}
        </nav>
        <Header />
        <main className="mx-auto w-full max-w-7xl flex-1 p-6 sm:p-8">
          <Routes>
            <Route path="/" element={<Navigate to="/inspirations" replace />} />
            <Route path="/jobs" element={<JobsPage />} />
            <Route path="/materials" element={<MaterialsPage />} />
            <Route path="/inspirations" element={<InspirationsPage />} />
            <Route path="/questions" element={<QuestionsPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/preferences" element={<Navigate to="/jobs?pref=open" replace />} />
            <Route path="*" element={<Navigate to="/inspirations" replace />} />
          </Routes>
        </main>
      </div>
      <AssistantPanel />
    </div>
  )
}

export default function App() {
  const repository = useApiRepository()
  return (
    <RepositoryContext.Provider value={repository}>
      <BrowserRouter><AppShell /></BrowserRouter>
    </RepositoryContext.Provider>
  )
}
