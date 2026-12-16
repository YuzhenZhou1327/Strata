import { z } from 'zod'

function normalizeColor(value: string): string | null {
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) return value
  const rgb = value.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i)
  if (!rgb) return null
  const channels = rgb.slice(1).map(Number)
  if (channels.some((channel) => channel > 255)) return null
  return `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

const colorSchema = z.string()
  .refine((value) => normalizeColor(value) !== null, '不支持的颜色格式')
  .transform((value) => normalizeColor(value)!)

const textStyleAttrsSchema = z.object({
  fontSize: z.enum(['14px', '16px', '18px', '20px', '24px']).nullable().optional(),
  color: colorSchema.nullable().optional(),
}).strict()

const markSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['bold', 'italic']) }).strict(),
  z.object({ type: z.literal('textStyle'), attrs: textStyleAttrsSchema.optional() }).strict(),
])

const textNodeSchema = z.object({
  type: z.literal('text'),
  text: z.string().max(20000),
  marks: z.array(markSchema).max(4).optional(),
}).strict()

const paragraphNodeSchema = z.object({
  type: z.literal('paragraph'),
  content: z.array(textNodeSchema).max(500).optional(),
}).strict()

const imageNodeSchema = z.object({
  type: z.literal('image'),
  attrs: z.object({
    src: z.string().max(1000).refine((value) => /^\/api\/inspirations\/[0-9a-f-]+\/assets\/[A-Za-z0-9_-]+(?:\.[a-z0-9]+)?$/i.test(value) || /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(value), '图片地址不受支持'),
    alt: z.string().max(300).nullable().optional(),
    title: z.string().max(300).nullable().optional(),
    width: z.enum(['25', '50', '75', '100']).nullable().optional(),
  }).strict(),
}).strict()

const listNodeSchema: z.ZodTypeAny = z.lazy(() => z.object({
  type: z.enum(['bulletList', 'orderedList']),
  attrs: z.object({
    start: z.number().int().min(1).max(9999).optional(),
    type: z.string().max(30).nullable().optional(),
  }).strict().optional(),
  content: z.array(listItemNodeSchema).max(500).optional(),
}).strict())

const listItemNodeSchema: z.ZodTypeAny = z.lazy(() => z.object({
  type: z.literal('listItem'),
  content: z.array(z.union([paragraphNodeSchema, listNodeSchema, imageNodeSchema])).max(20).optional(),
}).strict())

const cellAttrsSchema = z.object({
  colspan: z.number().int().min(1).max(20).optional(),
  rowspan: z.number().int().min(1).max(20).optional(),
  align: z.enum(['left', 'center', 'right']).nullable().optional(),
  colwidth: z.array(z.number().int().min(1).max(1000)).max(50).nullable().optional(),
}).strict()

const tableCellNodeSchema = z.object({
  type: z.enum(['tableCell', 'tableHeader']),
  attrs: cellAttrsSchema.optional(),
  content: z.array(z.union([paragraphNodeSchema, listNodeSchema, imageNodeSchema])).max(20).optional(),
}).strict()

const tableRowNodeSchema = z.object({
  type: z.literal('tableRow'),
  content: z.array(tableCellNodeSchema).max(50).optional(),
}).strict()

const tableNodeSchema = z.object({
  type: z.literal('table'),
  content: z.array(tableRowNodeSchema).max(500).optional(),
}).strict()

export const inspirationContentSchema = z.object({
  type: z.literal('doc'),
  content: z.array(z.union([paragraphNodeSchema, listNodeSchema, tableNodeSchema, imageNodeSchema])).max(1000),
}).strict().superRefine((doc, ctx) => {
  if (JSON.stringify(doc).length > 120000) ctx.addIssue({ code: 'custom', message: '正文体积超过 120 KB' })
  if (plainTextLength(doc) > 20000) ctx.addIssue({ code: 'custom', message: '正文最多 20,000 字' })
})

export function plainTextLength(doc: unknown): number {
  if (!doc || typeof doc !== 'object') return 0
  const value = doc as { text?: unknown; content?: unknown }
  const own = typeof value.text === 'string' ? value.text.length : 0
  const children = Array.isArray(value.content) ? value.content : []
  return own + children.reduce<number>((sum, child) => sum + plainTextLength(child), 0)
}

export function plainText(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return ''
  const value = doc as { text?: unknown; content?: unknown }
  const own = typeof value.text === 'string' ? value.text : ''
  const children = Array.isArray(value.content) ? value.content : []
  return [own, ...children.map(plainText)].filter(Boolean).join(' ')
}
