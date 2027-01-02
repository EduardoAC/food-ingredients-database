import '@fontsource-variable/archivo/standard.css'
import './styles.css'

// Copy buttons: <button data-copy="text to copy">Copy</button>
export function setUpCopyButtons(root: ParentNode = document): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>(
    'button[data-copy]'
  )) {
    const idle = button.textContent ?? 'Copy'
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy ?? '')
        button.textContent = 'Copied'
      } catch {
        button.textContent = 'Select and copy'
      }
      window.setTimeout(() => (button.textContent = idle), 1600)
    })
  }
}

setUpCopyButtons()
