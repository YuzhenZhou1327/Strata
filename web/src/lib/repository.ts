import { createContext, useContext } from 'react'
import type {
  AISettings,
  FeedbackAction,
  InterviewQuestion,
  JobStatus,
  JobWithStatus,
  Material,
  Preferences,
} from '@/types'

/**
 * 公开 Demo 的数据访问层接口，由浏览器内虚构数据适配器实现。
 */
export interface Repository {
  /** 按派生状态筛选岗位；sort=score 匹配分降序（默认，30 天无反馈沉底），sort=time 采集时间倒序 */
  listJobs(status?: JobStatus, sort?: 'score' | 'time'): Promise<JobWithStatus[]>
  /** 已入库但被当前偏好（职能/城市）隐藏的岗位数 */
  countHiddenJobs(): Promise<number>
  getJob(id: string): Promise<JobWithStatus | null>
  /** 追加一条反馈事件（不改写历史；不合适必传 reason 六选一，感兴趣可选三选） */
  addFeedback(
    jobId: string,
    action: FeedbackAction,
    reason: string | null,
    comment?: string,
  ): Promise<void>

  listMaterials(): Promise<Material[]>
  /** 新建或更新（按 id 判断），返回保存后的实体 */
  saveMaterial(material: Material): Promise<Material>
  deleteMaterial(id: string): Promise<void>
  /**
   * 对全部 materials 的 facets 去重并计数，返回按 count 降序的列表。
   * chips 完全由数据派生：某 value 的最后一条引用被移除后，chip 自动消失。
   */
  listFacets(): Promise<{ value: string; count: number }[]>

  listQuestions(): Promise<InterviewQuestion[]>
  saveQuestion(question: InterviewQuestion): Promise<InterviewQuestion>
  deleteQuestion(id: string): Promise<void>

  /**
   * 附件本体存取（10.9）：attachments 元信息随 saveMaterial 写入，
   * 文件本体由这两个方法单独存取。内存实现仅存会话内变量，刷新后丢失；
   * M2 接后端 + 对象存储后替换实现。
   */
  putAttachmentFile(materialId: string, file: File): Promise<void>
  getAttachmentFile(materialId: string, name: string): Promise<File | null>

  getPreferences(): Promise<Preferences>
  savePreferences(preferences: Preferences): Promise<Preferences>

  /** AI 配置只读：Key 由服务器管理，永不下发浏览器 */
  getAISettings(): Promise<AISettings>
}

export const RepositoryContext = createContext<Repository | null>(null)

export function useRepository(): Repository {
  const repo = useContext(RepositoryContext)
  if (!repo) {
    throw new Error('useRepository must be used within a RepositoryContext.Provider')
  }
  return repo
}
