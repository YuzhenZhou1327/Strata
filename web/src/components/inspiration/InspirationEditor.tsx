import { useRef, useState } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { Document } from '@tiptap/extension-document'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Text } from '@tiptap/extension-text'
import { TextStyle } from '@tiptap/extension-text-style'
import { Color } from '@tiptap/extension-color'
import { History } from '@tiptap/extension-history'
import { Bold } from '@tiptap/extension-bold'
import { Italic } from '@tiptap/extension-italic'
import { BulletList } from '@tiptap/extension-bullet-list'
import { OrderedList } from '@tiptap/extension-ordered-list'
import { ListItem } from '@tiptap/extension-list-item'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { Image } from '@tiptap/extension-image'
import {
  Bold as BoldIcon,
  Check,
  ChevronDown,
  ImagePlus,
  Italic as ItalicIcon,
  List,
  ListOrdered,
  LoaderCircle,
  Redo2,
  Table as TableIcon,
  Trash2,
  Undo2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { uploadInspirationAsset } from '@/lib/inspirationApi'
import { tableFromClipboard } from '@/lib/tablePaste'
import './inspiration.css'

const FONT_SIZES = [14, 16, 18, 20, 24]
const COLORS = ['#17243c', '#64748b', '#2563eb', '#0f766e', '#b45309', '#dc2626', '#7c3aed', '#000000']
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] }

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

interface Props {
  inspirationId: string
  title: string
  content: Record<string, unknown>
  state: SaveState
  errorMessage?: string
  hasConflict?: boolean
  autoFocus: boolean
  onTitleChange: (value: string) => void
  onContentChange: (value: Record<string, unknown>) => void
  onRetry: () => void
  onDelete: () => void
}

const StyledText = TextStyle.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fontSize: {
        default: null,
        parseHTML: (element) => FONT_SIZES.includes(Number.parseInt(element.style.fontSize, 10)) ? element.style.fontSize : null,
        renderHTML: (attributes) => FONT_SIZES.includes(Number.parseInt(attributes.fontSize, 10)) ? { style: `font-size: ${attributes.fontSize}` } : {},
      },
    }
  },
})

const StyledImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: '100',
        parseHTML: (element) => element.getAttribute('data-width') ?? '100',
        renderHTML: (attributes) => ({ 'data-width': attributes.width, style: `width:${attributes.width}%` }),
      },
    }
  },
})

function currentFormat(editor: Editor) {
  const sizes = new Set<string>()
  const colors = new Set<string>()
  let textNodes = 0
  let boldNodes = 0
  let italicNodes = 0
  editor.state.doc.nodesBetween(editor.state.selection.from, editor.state.selection.to, (node) => {
    if (!node.isText || !node.text?.length) return
    textNodes += 1
    if (node.marks.some((mark) => mark.type.name === 'bold')) boldNodes += 1
    if (node.marks.some((mark) => mark.type.name === 'italic')) italicNodes += 1
    const attributes = node.marks.find((mark) => mark.type.name === 'textStyle')?.attrs
    sizes.add(attributes?.fontSize ?? '16px')
    colors.add(attributes?.color ?? '#17243c')
  })
  if (!textNodes) {
    const attributes = editor.getAttributes('textStyle')
    if (attributes.fontSize) sizes.add(attributes.fontSize)
    if (attributes.color) colors.add(attributes.color)
  }
  return {
    bold: textNodes ? boldNodes === textNodes : editor.isActive('bold'),
    italic: textNodes ? italicNodes === textNodes : editor.isActive('italic'),
    boldMixed: boldNodes > 0 && boldNodes < textNodes,
    italicMixed: italicNodes > 0 && italicNodes < textNodes,
    fontSize: sizes.size === 1 ? [...sizes][0] : sizes.size > 1 ? '混合' : null,
    color: colors.size === 1 ? [...colors][0] : colors.size > 1 ? '混合' : null,
  }
}

function insertHtmlTable(editor: Editor, html: string) {
  if (editor.isActive('table')) {
    const { $from } = editor.state.selection
    for (let depth = $from.depth; depth >= 0; depth -= 1) {
      if ($from.node(depth).type.name === 'table') {
        editor.chain().focus().insertContentAt($from.after(depth), html).run()
        return
      }
    }
  }
  editor.chain().focus().insertContent(html).run()
}

export function InspirationEditor({ inspirationId, title, content, state, errorMessage, hasConflict, autoFocus, onTitleChange, onContentChange, onRetry, onDelete }: Props) {
  const [format, setFormat] = useState({ bold: false, italic: false, boldMixed: false, italicMixed: false, fontSize: null as string | null, color: null as string | null })
  const [fontMenu, setFontMenu] = useState(false)
  const [colorMenu, setColorMenu] = useState(false)
  const [customColor, setCustomColor] = useState('#2563eb')
  const [colorError, setColorError] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const editorRef = useRef<Editor | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)

  const insertImageFile = async (file: File) => {
    if (!IMAGE_TYPES.has(file.type)) {
      setUploadError('仅支持 PNG、JPEG、WebP 或 GIF 图片')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setUploadError('图片不能超过 10 MB')
      return
    }
    setUploading(true)
    setUploadError(null)
    try {
      const { url } = await uploadInspirationAsset(inspirationId, file)
      editorRef.current?.chain().focus().setImage({ src: url, alt: file.name }).updateAttributes('image', { width: '100' }).run()
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '图片上传失败，请重试')
    } finally {
      setUploading(false)
    }
  }

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [Document, Paragraph, Text, StyledText, Color, History, Bold, Italic, BulletList, OrderedList, ListItem, Table, TableRow, TableCell, TableHeader, StyledImage],
    content: content.type ? content : EMPTY_DOC,
    autofocus: autoFocus ? 'start' : false,
    editorProps: {
      attributes: {
        class: 'inspiration-rich-text min-h-[300px] flex-1 outline-none text-base leading-[1.8] text-[#17243c]',
        'aria-label': '灵感正文',
      },
      handleDOMEvents: {
        compositionstart: () => {
          composingRef.current = true
        },
        compositionend: () => {
          composingRef.current = false
          if (editorRef.current) onContentChange(editorRef.current.getJSON())
        },
      },
      handlePaste: (_view, event) => {
        const image = [...(event.clipboardData?.files ?? [])].find((file) => IMAGE_TYPES.has(file.type))
        if (image) {
          event.preventDefault()
          void insertImageFile(image)
          return true
        }
        const html = event.clipboardData?.getData('text/html') ?? ''
        const text = event.clipboardData?.getData('text/plain') ?? ''
        const table = tableFromClipboard(html, text)
        if (!table) return false
        event.preventDefault()
        if (editorRef.current) insertHtmlTable(editorRef.current, table)
        return true
      },
      handleDrop: (_view, event) => {
        const image = [...(event.dataTransfer?.files ?? [])].find((file) => IMAGE_TYPES.has(file.type))
        if (!image) return false
        event.preventDefault()
        void insertImageFile(image)
        return true
      },
    },
    onCreate: ({ editor: current }) => {
      editorRef.current = current
      setFormat(currentFormat(current))
    },
    onUpdate: ({ editor: current }) => {
      if (!composingRef.current) onContentChange(current.getJSON())
      setFormat(currentFormat(current))
    },
    onSelectionUpdate: ({ editor: current }) => setFormat(currentFormat(current)),
  })

  if (!editor) return <p className="text-sm text-muted-foreground">编辑器加载中…</p>

  const applyStyle = (property: 'font-size' | 'color', value: string) => {
    const attribute = property === 'font-size' ? 'fontSize' : 'color'
    const { from, to, empty } = editor.state.selection
    if (empty) {
      const currentAttributes = editor.getAttributes('textStyle')
      editor.chain().focus().setMark('textStyle', { ...currentAttributes, [attribute]: value }).run()
    } else {
      const markType = editor.schema.marks.textStyle
      let transaction = editor.state.tr
      editor.state.doc.nodesBetween(from, to, (node, position) => {
        if (!node.isText || !node.text?.length) return
        const start = Math.max(from, position)
        const end = Math.min(to, position + node.nodeSize)
        if (end <= start) return
        const currentAttributes = node.marks.find((mark) => mark.type.name === 'textStyle')?.attrs ?? {}
        transaction = transaction.addMark(start, end, markType.create({ ...currentAttributes, [attribute]: value }))
      })
      editor.view.dispatch(transaction.scrollIntoView())
      editor.chain().focus().run()
    }
    setFontMenu(false)
    setColorMenu(false)
    setFormat(currentFormat(editor))
  }

  const applyCustomColor = () => {
    if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(customColor)) {
      setColorError(true)
      return
    }
    setColorError(false)
    applyStyle('color', customColor)
  }

  const editImageAlt = () => {
    const attributes = editor.getAttributes('image')
    const alt = window.prompt('图片替代文本', attributes.alt ?? '')
    if (alt !== null) editor.chain().focus().updateAttributes('image', { alt }).run()
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex items-start justify-between gap-3">
        <Input
          aria-label="灵感标题"
          className="h-auto min-w-0 flex-1 border-0 bg-transparent p-0 text-[28px] font-semibold leading-snug tracking-[-0.02em] shadow-none focus-visible:ring-0"
          placeholder="给这个想法起个名字…"
          maxLength={200}
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label="删除灵感"
          className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          onClick={onDelete}
        >
          <Trash2 />删除灵感
        </Button>
      </div>

      <div className="sticky top-0 z-20 mt-5 flex flex-wrap items-center gap-1 border-y bg-white py-2">
        <Button variant="ghost" size="icon-sm" aria-label="加粗（Ctrl/Cmd+B）" aria-pressed={format.bold} title={format.boldMixed ? '选区包含部分加粗文字' : '加粗（Ctrl/Cmd+B）'} className={format.bold ? 'bg-accent text-primary' : format.boldMixed ? 'bg-muted text-foreground' : ''} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().toggleBold().run() }}>
          <BoldIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="斜体（Ctrl/Cmd+I）" aria-pressed={format.italic} title={format.italicMixed ? '选区包含部分斜体文字' : '斜体（Ctrl/Cmd+I）'} className={format.italic ? 'bg-accent text-primary' : format.italicMixed ? 'bg-muted text-foreground' : ''} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().toggleItalic().run() }}>
          <ItalicIcon />
        </Button>
        <div className="relative">
          <Button variant="ghost" size="sm" aria-label="字号" onClick={() => { setFontMenu((value) => !value); setColorMenu(false) }}>
            {format.fontSize ?? '16px'}<ChevronDown className="size-3.5" />
          </Button>
          {fontMenu && (
            <div className="absolute top-9 left-0 z-30 w-28 rounded-md border bg-white p-1 shadow-lg">
              {FONT_SIZES.map((size) => (
                <button key={size} type="button" className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-sm hover:bg-muted" onMouseDown={(event) => { event.preventDefault(); applyStyle('font-size', `${size}px`) }}>
                  {size}px{format.fontSize === `${size}px` && <Check className="size-3.5 text-primary" />}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="relative">
          <Button variant="ghost" size="icon-sm" aria-label="文字颜色" onClick={() => { setColorMenu((value) => !value); setFontMenu(false) }}>
            <span className="text-base font-medium leading-none" style={{ textDecoration: 'underline', textDecorationColor: format.color ?? '#64748b', textDecorationThickness: 2 }}>A</span>
          </Button>
          {colorMenu && (
            <div className="absolute top-9 left-0 z-30 w-64 rounded-md border bg-white p-3 shadow-lg">
              <div className="grid grid-cols-4 gap-2">
                {COLORS.map((color) => (
                  <button key={color} type="button" aria-label={`颜色 ${color}`} className="flex size-10 items-center justify-center rounded-md border" style={{ backgroundColor: color }} onMouseDown={(event) => { event.preventDefault(); applyStyle('color', color) }}>
                    {format.color === color && <Check className="size-4 text-white" />}
                  </button>
                ))}
              </div>
              <div className="mt-3 border-t pt-3">
                <label className="text-xs text-muted-foreground" htmlFor="custom-color">自定义 HEX</label>
                <div className="mt-1.5 flex gap-2">
                  <input id="custom-color" aria-label="自定义 HEX 颜色" className="min-w-0 flex-1 rounded-md border px-2 py-1.5 text-sm" value={customColor} onChange={(event) => { setCustomColor(event.target.value); setColorError(false) }} />
                  <input aria-label="选择颜色" type="color" className="h-9 w-10 cursor-pointer rounded border bg-white p-0.5" value={/^#[0-9a-fA-F]{6}$/.test(customColor) ? customColor : '#2563eb'} onChange={(event) => setCustomColor(event.target.value)} />
                </div>
                {colorError && <p className="mt-1 text-xs text-destructive">请输入 #RGB 或 #RRGGBB 格式</p>}
                <Button size="sm" className="mt-2 w-full" onMouseDown={(event) => { event.preventDefault(); applyCustomColor() }}>应用颜色</Button>
              </div>
            </div>
          )}
        </div>
        <span className="mx-1 h-5 w-px bg-border" />
        <Button variant="ghost" size="icon-sm" aria-label="无序列表" aria-pressed={editor.isActive('bulletList')} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().toggleBulletList().run() }}><List /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="有序列表" aria-pressed={editor.isActive('orderedList')} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().toggleOrderedList().run() }}><ListOrdered /></Button>
        <Button variant="ghost" size="sm" aria-label="插入表格" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() }}><TableIcon />表格</Button>
        <Button variant="ghost" size="sm" aria-label="上传图片" disabled={uploading} onClick={() => imageInputRef.current?.click()}>{uploading ? <LoaderCircle className="animate-spin" /> : <ImagePlus />}图片</Button>
        <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void insertImageFile(file) }} />
        {editor.isActive('image') && <>
          <Button variant="ghost" size="sm" onClick={editImageAlt}>替代文本</Button>
          {(['25', '50', '75', '100'] as const).map((width) => <Button key={width} variant="ghost" size="sm" aria-label={`图片宽度 ${width}%`} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().updateAttributes('image', { width }).run() }}>{width}%</Button>)}
          <Button variant="ghost" size="icon-sm" aria-label="删除图片" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().deleteSelection().run() }}><Trash2 /></Button>
        </>}
        {editor.isActive('table') && <>
          <Button variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().addRowAfter().run() }}>行+</Button>
          <Button variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().addColumnAfter().run() }}>列+</Button>
          <Button variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().deleteRow().run() }}>删行</Button>
          <Button variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().deleteColumn().run() }}>删列</Button>
          <Button variant="ghost" size="sm" onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().deleteTable().run() }}>删表</Button>
        </>}
        <span className="mx-1 h-5 w-px bg-border" />
        <Button variant="ghost" size="icon-sm" aria-label="撤销" disabled={!editor.can().undo()} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().undo().run() }}><Undo2 /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="重做" disabled={!editor.can().redo()} onMouseDown={(event) => { event.preventDefault(); editor.chain().focus().redo().run() }}><Redo2 /></Button>
      </div>
      {uploadError && <p role="alert" className="mt-2 text-xs text-destructive">{uploadError}</p>}

      <div className="relative flex-1 overflow-y-auto py-5">
        {editor.isEmpty && <span className="pointer-events-none absolute top-5 left-0 text-muted-foreground">先记下一句话…</span>}
        <EditorContent editor={editor} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs text-muted-foreground">
        <span>{editor.getText().length} 字 · 实时自动保存</span>
        {state === 'saving' && <span className="inline-flex items-center gap-1"><LoaderCircle className="size-3.5 animate-spin" />正在自动保存…</span>}
        {state === 'saved' && <span className="inline-flex items-center gap-1"><Check className="size-3.5 text-emerald-600" />已自动保存</span>}
        {state === 'error' && (
          <span className="inline-flex flex-wrap items-center gap-2 text-amber-700">
            保存失败{errorMessage ? `：${errorMessage}` : ''}，内容仍保留
            <button type="button" className="underline underline-offset-2" onClick={onRetry}>{hasConflict ? '查看冲突' : '重试'}</button>
          </span>
        )}
      </div>
    </div>
  )
}
