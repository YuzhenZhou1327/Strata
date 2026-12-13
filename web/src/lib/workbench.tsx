import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

export type WorkbenchMode = 'daily' | 'personal' | 'career'
export type ModuleId = 'jobs' | 'materials' | 'inspirations' | 'questions' | 'ai-settings'
export type StartupBehavior = 'restore' | 'fixed'

export interface WorkbenchSettings {
  configVersion: 2
  mode: WorkbenchMode
  modules: Record<ModuleId, boolean>
  defaultHome: string
  startup: StartupBehavior
  lastPath?: string
}

export const WORKBENCH_STORAGE_KEY = 'nextcareer.workbench.v1'
export const MODULE_LABELS: Record<ModuleId, string> = {
  jobs: '岗位流', materials: '项目库', inspirations: '灵感库', questions: '问题库', 'ai-settings': '历史对话',
}
export const MODE_LABELS: Record<WorkbenchMode, string> = { daily: '日常工作', personal: '个人空间', career: '求职准备' }

const presets: Record<WorkbenchMode, Pick<WorkbenchSettings, 'modules' | 'defaultHome'>> = {
  daily: {
    modules: { jobs: false, materials: true, inspirations: true, questions: false, 'ai-settings': true },
    defaultHome: '/inspirations',
  },
  personal: {
    modules: { jobs: false, materials: true, inspirations: true, questions: true, 'ai-settings': true },
    defaultHome: '/materials',
  },
  career: {
    modules: { jobs: true, materials: true, inspirations: true, questions: true, 'ai-settings': true },
    defaultHome: '/jobs',
  },
}

export const DEFAULT_WORKBENCH: WorkbenchSettings = {
  configVersion: 2, mode: 'daily', ...presets.daily, startup: 'restore',
}

function sanitize(value: unknown): WorkbenchSettings {
  if (!value || typeof value !== 'object') return DEFAULT_WORKBENCH
  const input = value as Partial<WorkbenchSettings>
  if (input.configVersion !== 2) return DEFAULT_WORKBENCH
  const mode: WorkbenchMode = input.mode && input.mode in presets ? input.mode : 'daily'
  const modules = { ...presets[mode].modules }
  for (const id of Object.keys(modules) as ModuleId[]) {
    if (typeof input.modules?.[id] === 'boolean') modules[id] = input.modules[id]
  }
  if (!Object.values(modules).some(Boolean)) modules.materials = true
  const startup: StartupBehavior = input.startup === 'fixed' ? 'fixed' : 'restore'
  const defaultHome = typeof input.defaultHome === 'string' && input.defaultHome.startsWith('/') ? input.defaultHome : presets[mode].defaultHome
  return { configVersion: 2, mode, modules, defaultHome, startup, lastPath: typeof input.lastPath === 'string' ? input.lastPath : undefined }
}

export function loadWorkbench(): WorkbenchSettings {
  try {
    const stored = localStorage.getItem(WORKBENCH_STORAGE_KEY)
    return stored ? sanitize(JSON.parse(stored)) : DEFAULT_WORKBENCH
  } catch {
    return DEFAULT_WORKBENCH
  }
}

export function moduleForPath(pathname: string): ModuleId | null {
  if (pathname.startsWith('/jobs') || pathname.startsWith('/preferences')) return 'jobs'
  if (pathname.startsWith('/materials')) return 'materials'
  if (pathname.startsWith('/inspirations')) return 'inspirations'
  if (pathname.startsWith('/questions')) return 'questions'
  if (pathname.startsWith('/ai-settings')) return 'ai-settings'
  return null
}

export function defaultHomeFor(settings: WorkbenchSettings): string {
  const moduleId = moduleForPath(settings.defaultHome)
  if (moduleId && settings.modules[moduleId]) return settings.defaultHome
  return (Object.keys(settings.modules) as ModuleId[]).find((id) => settings.modules[id])
    ? `/${(Object.keys(settings.modules) as ModuleId[]).find((id) => settings.modules[id])}`
    : '/materials'
}

export function restorePathFor(settings: WorkbenchSettings): string {
  const fallback = defaultHomeFor(settings)
  if (settings.startup === 'fixed' || !settings.lastPath) return fallback
  const path = settings.lastPath.split('?')[0]
  const moduleId = moduleForPath(path)
  return moduleId && settings.modules[moduleId] ? settings.lastPath : fallback
}

interface WorkbenchContextValue {
  settings: WorkbenchSettings
  updateSettings: (patch: Partial<WorkbenchSettings>) => void
  applyPreset: (mode: WorkbenchMode) => void
  resetSettings: () => void
  rememberPath: (path: string) => void
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null)

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<WorkbenchSettings>(loadWorkbench)
  useEffect(() => {
    localStorage.setItem(WORKBENCH_STORAGE_KEY, JSON.stringify(settings))
  }, [settings])
  const updateSettings = useCallback((patch: Partial<WorkbenchSettings>) => {
    setSettings((current) => sanitize({ ...current, ...patch }))
  }, [])
  const applyPreset = useCallback((mode: WorkbenchMode) => {
    setSettings((current) => sanitize({ ...current, mode, ...presets[mode] }))
  }, [])
  const resetSettings = useCallback(() => setSettings(DEFAULT_WORKBENCH), [])
  const rememberPath = useCallback((path: string) => {
    setSettings((current) => current.lastPath === path ? current : { ...current, lastPath: path })
  }, [])
  const value = useMemo(() => ({ settings, updateSettings, applyPreset, resetSettings, rememberPath }), [settings, updateSettings, applyPreset, resetSettings, rememberPath])
  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>
}

export function useWorkbench() {
  const context = useContext(WorkbenchContext)
  if (!context) throw new Error('useWorkbench must be used within WorkbenchProvider')
  return context
}
