import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isCatalogModelUsable, resolveDefaultModelId, usableModelOptions } from '../src/lib/aiSettingsRules'
import { hintsFor } from '../src/lib/collectionHints'
import { formatPreferenceNumberInput, parsePreferenceNumbers } from '../src/lib/preferenceInputs'

test('新建会话只按 enabled/configured 判断，未配置价格的模型仍可用', () => {
  const unpriced = { enabled: true, configured: true, priceConfigured: false, pricing: null }
  assert.equal(isCatalogModelUsable(unpriced), true)
  assert.equal(isCatalogModelUsable({ enabled: false, configured: true }), false)
  assert.equal(isCatalogModelUsable({ enabled: true, configured: false }), false)
})

test('用途模型下拉只列出启用、有密钥、已填上游名且支持流式的模型，不要求价格或 usage', () => {
  const providers = [
    {
      id: 'deep',
      label: 'DeepSeek',
      enabled: true,
      apiKey: 'sk-new',
      savedApiKey: '',
      models: [
        { id: 'chat', label: 'Chat', model: 'deepseek-chat', capabilities: { streaming: true, usage: false } },
        { id: 'embed', label: 'Embed', model: 'text-embedding', capabilities: { streaming: false, usage: true } },
        { id: 'blank', label: 'Blank', model: '  ', capabilities: { streaming: true, usage: true } },
      ],
    },
    {
      id: 'saved',
      label: 'Moonshot',
      enabled: true,
      apiKey: '',
      savedApiKey: '•••1234',
      models: [{ id: 'kimi', label: 'Kimi', model: 'kimi-k2', capabilities: { streaming: true, usage: true } }],
    },
    {
      id: 'disabled',
      label: 'Disabled',
      enabled: false,
      apiKey: 'sk-disabled',
      savedApiKey: '•••0000',
      models: [{ id: 'off', label: 'Off', model: 'off-model', capabilities: { streaming: true, usage: true } }],
    },
    {
      id: 'nokey',
      label: 'NoKey',
      enabled: true,
      apiKey: ' ',
      savedApiKey: '',
      models: [{ id: 'nokey-model', label: 'NoKey Model', model: 'nokey', capabilities: { streaming: true, usage: true } }],
    },
  ]
  assert.deepEqual(usableModelOptions(providers), [
    { id: 'chat', label: 'DeepSeek / Chat' },
    { id: 'kimi', label: 'Moonshot / Kimi' },
  ])
})

test('默认模型失效时回退到首个可用模型，未指定保持未指定', () => {
  const options = [{ id: 'chat' }, { id: 'kimi' }]
  assert.equal(resolveDefaultModelId('kimi', options), 'kimi')
  assert.equal(resolveDefaultModelId('deleted', options), 'chat')
  assert.equal(resolveDefaultModelId('deleted', []), null)
  assert.equal(resolveDefaultModelId(null, options), null)
})

test('经验年限与薪资必须为非负整数，清空不变成 0', () => {
  assert.deepEqual(parsePreferenceNumbers('  ', ''), {
    salaryMin: null,
    experienceMin: null,
    errors: { salaryMin: null, experienceMin: null },
  })
  assert.equal(formatPreferenceNumberInput(0), '0')
  assert.equal(formatPreferenceNumberInput(null), '')

  const valid = parsePreferenceNumbers('8000', '3')
  assert.equal(valid.salaryMin, 8000)
  assert.equal(valid.experienceMin, 3)
  assert.equal(valid.errors.salaryMin, null)
  assert.equal(valid.errors.experienceMin, null)

  const zero = parsePreferenceNumbers('0', '0')
  assert.equal(zero.salaryMin, 0)
  assert.equal(zero.experienceMin, 0)
  assert.equal(zero.errors.salaryMin, null)
  assert.equal(zero.errors.experienceMin, null)

  const fractional = parsePreferenceNumbers('8000', '2.5')
  assert.equal(fractional.salaryMin, 8000)
  assert.equal(fractional.experienceMin, null)
  assert.match(fractional.errors.experienceMin ?? '', /整数/)

  const decimalSalary = parsePreferenceNumbers('8000.5', '2')
  assert.equal(decimalSalary.salaryMin, null)
  assert.ok(decimalSalary.errors.salaryMin)
  assert.equal(decimalSalary.experienceMin, 2)
  assert.equal(decimalSalary.errors.experienceMin, null)

  const negative = parsePreferenceNumbers('-1', '-2')
  assert.equal(negative.salaryMin, null)
  assert.equal(negative.experienceMin, null)
  assert.ok(negative.errors.salaryMin)
  assert.ok(negative.errors.experienceMin)

  const infinite = parsePreferenceNumbers('1e999', 'Infinity')
  assert.ok(infinite.errors.salaryMin)
  assert.ok(infinite.errors.experienceMin)
})

test('采集有新增时仍展示偏好不可用及城市补码说明', () => {
  const run = {
    id: 'run-1',
    status: 'completed',
    inserted: 3,
    preferencesAvailable: false,
    searched: 10,
    search: {
      keywords: ['产品经理'],
      cities: ['010', '020'],
      cityNames: ['上海'],
      unmappedLocations: ['西安'],
      citySource: 'preferences',
    },
    sources: [],
  }
  const hints = hintsFor(run as Parameters<typeof hintsFor>[0])
  assert.ok(hints.some((hint) => hint.includes('偏好不可用，本轮未按偏好筛选')))
  const cityHint = hints.find((hint) => hint.includes('西安'))
  assert.ok(cityHint)
  assert.match(cityHint ?? '', /已尝试用.*备用城市码补搜/)
  assert.equal(cityHint?.includes('未参与搜索'), false)

  const clean = hintsFor({ ...run, preferencesAvailable: true, search: { ...run.search, unmappedLocations: [] } } as Parameters<typeof hintsFor>[0])
  assert.deepEqual(clean, [])

  const noInsert = hintsFor({
    ...run,
    inserted: 0,
    preferencesAvailable: true,
    alreadyKnown: 2,
    filterReasons: { 城市不匹配: 4 },
    search: { ...run.search, unmappedLocations: [] },
  } as Parameters<typeof hintsFor>[0])
  assert.ok(noInsert.some((hint) => hint.includes('城市不匹配')))
  assert.ok(noInsert.some((hint) => hint.includes('之前已采集过')))

  assert.deepEqual(hintsFor({ ...run, demo: true } as Parameters<typeof hintsFor>[0]), [])
})
