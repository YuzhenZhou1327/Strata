import { DEMO_IDS, type DemoState } from './data'
import legacySeed from './seed-v1.json'

function matchesSeed(record: unknown, seed: unknown) {
  // The v1 Demo persisted these records in seed order. An exact match is safe to replace.
  return JSON.stringify(record) === JSON.stringify(seed)
}

function mergeRecords<T extends { id: string }>(saved: T[], legacy: { id: string }[], fresh: T[]) {
  const previous = new Map(legacy.map((record) => [record.id, record]))
  const current = new Map(fresh.map((record) => [record.id, record]))
  const savedIds = new Set(saved.map((record) => record.id))
  const kept = saved.map((record) => matchesSeed(record, previous.get(record.id)) ? current.get(record.id) ?? record : record)
  // A missing legacy ID is a user deletion. Only add IDs introduced by this seed.
  return [...kept, ...fresh.filter((record) => !previous.has(record.id) && !savedIds.has(record.id))]
}

export function migrateDemoSeed(state: DemoState, fresh: DemoState): DemoState {
  const ownedAttachments = state.attachments[DEMO_IDS.material]
  const hasOwnedAttachments = Boolean(ownedAttachments && Object.keys(ownedAttachments).length)
  const legacyMaterials = hasOwnedAttachments ? legacySeed.materials.filter(({ id }) => id !== DEMO_IDS.material) : legacySeed.materials
  const materials = mergeRecords(state.materials, legacyMaterials, fresh.materials)
  const materialIds = new Set(materials.map(({ id }) => id))
  const questions = mergeRecords(state.questions, legacySeed.questions, fresh.questions.map((question) => ({
    ...question,
    linkedMaterialId: question.linkedMaterialId && materialIds.has(question.linkedMaterialId) ? question.linkedMaterialId : null,
  })))
  const conversations = mergeRecords(state.conversations, legacySeed.conversations, fresh.conversations.map((conversation) => ({
    ...conversation,
    contextSelection: { ...conversation.contextSelection, materialIds: conversation.contextSelection.materialIds.filter((id) => materialIds.has(id)) },
  })))
  const seededMaterial = fresh.materials.find(({ id }) => id === DEMO_IDS.material)
  return {
    ...state,
    seedVersion: fresh.seedVersion,
    jobs: mergeRecords(state.jobs, legacySeed.jobs, fresh.jobs),
    materials,
    questions,
    inspirations: mergeRecords(state.inspirations, legacySeed.inspirations, fresh.inspirations),
    conversations,
    preferences: matchesSeed(state.preferences, legacySeed.preferences) ? fresh.preferences : state.preferences,
    attachments: seededMaterial && materials.includes(seededMaterial) ? { ...state.attachments, ...fresh.attachments } : state.attachments,
  }
}
