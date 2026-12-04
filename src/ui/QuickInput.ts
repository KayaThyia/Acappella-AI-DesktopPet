export class QuickInput {
  readonly form = document.querySelector<HTMLFormElement>('#quick')!
  readonly field = document.querySelector<HTMLInputElement>('#prompt')!
  private readonly mic = document.querySelector<HTMLButtonElement>('#mic')!
  constructor(
    submit: (value: string) => void,
    screen: () => void,
    voice: () => void,
    private readonly onClose: () => void,
    private readonly onVisibilityChange?: (visible: boolean) => void,
  ) {
    this.form.onsubmit = e => {
      e.preventDefault()
      const text = this.field.value.trim()
      if (text) { this.field.value = ''; submit(text) }
    }
    document.querySelector<HTMLButtonElement>('#screen')!.onclick = screen
    this.mic.onclick = voice
    document.querySelector<HTMLButtonElement>('#quick-open')!.onclick = () => this.toggle()
    document.querySelector<HTMLButtonElement>('#quick-close')!.onclick = () => this.hide()
  }
  get visible() { return !this.form.hidden }
  show() {
    this.form.hidden = false
    this.onVisibilityChange?.(true)
    this.field.focus()
  }
  hide() {
    if (this.form.hidden) return
    this.form.hidden = true
    this.onClose()
    this.onVisibilityChange?.(false)
  }
  toggle() { this.form.hidden ? this.show() : this.hide() }
  recording(on: boolean) {
    this.mic.classList.toggle('recording', on)
    this.mic.setAttribute('aria-pressed', String(on))
    this.mic.title = on ? '结束录音' : '语音输入'
  }
}
