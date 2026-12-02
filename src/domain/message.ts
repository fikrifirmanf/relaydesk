export const MESSAGE_LIMIT = 4096
export const DRAFT_LIMIT = 8192
export const messageStyles = ['bold', 'italic', 'strike', 'code', 'link'] as const
export type MessageStyle = (typeof messageStyles)[number]
export type DraftFormat = 'plain' | 'markdown'
type TextRange = { offset: number; length: number }
export type MessageMark =
  | (TextRange & { kind: Exclude<MessageStyle, 'link'> })
  | (TextRange & { kind: 'link'; url: string })
export type Message = { text: string; marks: MessageMark[] }
