import { $ } from './dom.js';

// --- Modals (settings, help): same overlay pattern as polyomino-panel
const modals = [];
export function setupModal(modalId, openBtnId, onOpen) {
  const modal = $(modalId), openBtn = $(openBtnId);
  const close = () => { modal.classList.add('modal-hidden'); openBtn.focus(); };
  const open = () => { onOpen?.(); modal.classList.remove('modal-hidden'); modal.querySelector('[data-close]').focus(); };
  openBtn.addEventListener('click', open);
  modal.querySelector('[data-close]').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  modals.push({ modal, close });
  return { open, close };
}
export const modalOpen = () => modals.some(({ modal }) => !modal.classList.contains('modal-hidden'));
/** Close the dialog that is showing, if one is. */
export const closeOpenModal = () => modals.find(({ modal }) => !modal.classList.contains('modal-hidden'))?.close();
