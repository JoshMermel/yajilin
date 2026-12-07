import { $ } from './dom.js';

// --- Modals (settings, help): same overlay pattern as polyomino-panel
// A closed modal is only faded out (so it can fade back in), so it is also made inert: Tab must not reach its buttons. While one is
// open, the page behind it is inert too, so Tab stays in the dialog.
const modals = [];
const usable = (el) => el && el !== document.body && el.isConnected && !el.closest('[inert]') && el.getClientRects().length > 0;
const pageBehind = () => [...document.body.children].filter((el) => !el.classList.contains('modal-overlay') && el.tagName !== 'SCRIPT');
const isOpen = (modal) => !modal.classList.contains('modal-hidden');

export function setupModal(modalId, openBtnId, onOpen) {
  const modal = $(modalId), openBtn = $(openBtnId);
  modal.inert = !isOpen(modal);
  let back = null;                                  // where the focus was when it opened: it goes back there on close
  const close = () => {
    if (!isOpen(modal)) return;
    modal.classList.add('modal-hidden');
    modal.inert = true;
    if (!modalOpen()) for (const el of pageBehind()) el.inert = false;
    const to = [back, openBtn].find(usable);
    if (to) to.focus(); else document.activeElement?.blur?.();
    back = null;
  };
  const open = () => {
    onOpen?.();                                     // (may close another dialog first: the print dialog closes Settings)
    back = document.activeElement;
    for (const el of pageBehind()) el.inert = true;
    modal.inert = false;
    modal.classList.remove('modal-hidden');
    modal.querySelector('[data-close]').focus();
  };
  openBtn.addEventListener('click', open);
  modal.querySelector('[data-close]').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  modals.push({ modal, close });
  return { open, close };
}
export const modalOpen = () => modals.some(({ modal }) => isOpen(modal));
/** Close the dialog that is showing, if one is. */
export const closeOpenModal = () => modals.find(({ modal }) => isOpen(modal))?.close();
