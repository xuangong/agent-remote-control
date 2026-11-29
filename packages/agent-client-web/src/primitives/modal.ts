import { useEffect, useLayoutEffect, useRef, type DialogHTMLAttributes, type RefObject } from 'react';

/**
 * The behaviour every modal of the kit shares, on a native `<dialog>`: it is shown modally while `open` (so focus is trapped and the page behind is inert), and
 * Escape, a press on the backdrop and the browser's own close ask the owner to close through `onClose`, which must be idempotent. A press that starts on the
 * backdrop dismisses it, but not one that closes an open menu. Spread `props` on the dialog.
 */
export function useModalDialog(open: boolean, onClose: () => void): { ref: RefObject<HTMLDialogElement>; props: DialogHTMLAttributes<HTMLDialogElement> } {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  // Closing in the cleanup, before React removes the node, lets the browser return focus when the modal unmounts while open.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    if (!node.open) node.showModal();
    return () => node.close();
  }, [open]);
  // This window capture listener runs before a Menu's document listener closes the menu.
  useEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    const press = (event: MouseEvent) => {
      const box = node.getBoundingClientRect();
      const outside = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
      pressedBackdrop.current = event.target === node && outside && !node.querySelector('[role="menu"]');
    };
    window.addEventListener('pointerdown', press, true);
    return () => window.removeEventListener('pointerdown', press, true);
  }, [open]);
  return {
    ref,
    props: {
      // Escape belongs to this modal's cancellation policy rather than a containing panel.
      onKeyDown: event => { if (event.key === 'Escape') event.stopPropagation(); },
      onCancel: event => { event.preventDefault(); onClose(); },
      // Browsers queue the close event: ignore one that arrives after the modal was opened again.
      onClose: event => { if (open && !event.currentTarget.open) onClose(); },
      onClick: event => {
        if (pressedBackdrop.current && event.target === event.currentTarget) onClose();
        pressedBackdrop.current = false;
      },
    },
  };
}
