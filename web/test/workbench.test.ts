import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_WORKBENCH, defaultHomeFor, loadWorkbench, restorePathFor, WORKBENCH_STORAGE_KEY } from '../src/lib/workbench'

function stored(value: unknown) {
  globalThis.localStorage = { getItem: () => JSON.stringify(value), setItem: () => undefined } as Storage
}

test('日常工作为资产沉淀视图，默认灵感库，启动恢复受显隐约束', () => {
  assert.equal(defaultHomeFor(DEFAULT_WORKBENCH), '/inspirations')
  assert.deepEqual(DEFAULT_WORKBENCH.modules, { jobs: false, materials: true, inspirations: true, questions: false, 'ai-settings': true })
  assert.equal(restorePathFor({ ...DEFAULT_WORKBENCH, lastPath: '/materials' }), '/materials')
  assert.equal(restorePathFor({ ...DEFAULT_WORKBENCH, lastPath: '/jobs?focus=1' }), '/inspirations')
  assert.equal(restorePathFor({ ...DEFAULT_WORKBENCH, startup: 'fixed', lastPath: '/materials' }), '/inspirations')
})

test('设备配置损坏或全部隐藏时安全回退，保留 nextcareer 存储键', () => {
  assert.equal(WORKBENCH_STORAGE_KEY, 'nextcareer.workbench.v1')
  stored({ configVersion: 2, mode: 'personal', modules: { jobs: false, materials: false, inspirations: false, questions: false, 'ai-settings': false } })
  const settings = loadWorkbench()
  assert.equal(settings.modules.materials, true)
  assert.equal(defaultHomeFor(settings), '/materials')
})

test('旧结构无 configVersion 时丢弃旧显隐并迁移到日常默认', () => {
  stored({ mode: 'daily', modules: { jobs: true, materials: true, inspirations: true, questions: true, 'ai-settings': true }, defaultHome: '/materials', startup: 'restore' })
  const settings = loadWorkbench()
  assert.equal(settings.configVersion, 2)
  assert.deepEqual(settings, DEFAULT_WORKBENCH)
})
