// The dialog owns its form lifecycle. Callers supply form markup and save
// callbacks, and resolve focus targets in their own (possibly rerendered) view.
export function createDialog(dialog, {captureOpener, restoreFocus, guardBackdropClick}) {
  const form = dialog.querySelector('form');
  const title = dialog.querySelector('#dialog-title');
  const fields = dialog.querySelector('#fields');
  const error = dialog.querySelector('#form-error');
  const dismiss = dialog.querySelector('#close');
  const submit = dialog.querySelector('#submit');
  let opener;
  let save;
  let afterSave;
  let saving = false;
  let backdrop;
  let press;
  let dirty;

  function open(heading, html, onSubmit, label = 'Kaydet', target = captureOpener(), {variant = '', dismissLabel, manualEntry = false, afterSave: onSave, backdrop: dismissBackdrop = false} = {}) {
    const replacing = dialog.open;
    if (!replacing) opener = target;
    save = onSubmit;
    afterSave = onSave;
    backdrop = dismissBackdrop;
    press = null;
    dirty = false;
    title.textContent = heading;
    fields.innerHTML = html;
    fields.classList.toggle('manual-form-entry',manualEntry);
    error.textContent = '';
    dialog.dataset.variant = variant;
    dismiss.textContent = dismissLabel ?? '×';
    dismiss.setAttribute('aria-label', dismissLabel ?? 'Kapat');
    submit.textContent = label;
    submit.hidden = !onSubmit;
    if (!replacing) dialog.showModal();
    dialog.scrollTop = 0;
    title.focus({preventScroll:true});
  }

  function openSheet(heading, html) {
    dialog.classList.add('navigation-sheet');
    dialog.ownerDocument.documentElement.classList.add('navigation-sheet-open');
    open(heading, html, null, undefined, undefined, {backdrop:'menu'});
  }

  function close() {
    if (!dialog.open) return false;
    const target = opener;
    opener = save = afterSave = press = null;
    backdrop = false;
    fields.classList.remove('manual-form-entry');
    dialog.classList.remove('navigation-sheet');
    dialog.ownerDocument.documentElement.classList.remove('navigation-sheet-open');
    dialog.close();
    restoreFocus(target);
    return true;
  }

  function showError(message) {
    error.textContent = message;
    error.focus();
  }

  const canDismissBackdrop = () => dialog.open && (backdrop === 'menu' || (backdrop === 'pristine' && !dirty));
  function isBackdrop({target, clientX, clientY}) {
    if (target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom;
  }
  function samePress(event) {
    return press && event.pointerId === press.id &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 8;
  }
  dialog.addEventListener('pointerdown', event => {
    press = canDismissBackdrop() && event.isPrimary && event.button === 0 && isBackdrop(event)
      ? {id:event.pointerId, x:event.clientX, y:event.clientY, released:false} : null;
  });
  dialog.addEventListener('pointermove', event => {
    if (press?.id === event.pointerId && (!samePress(event) || !isBackdrop(event))) press = null;
  });
  dialog.addEventListener('pointerup', event => {
    if (samePress(event) && isBackdrop(event)) press.released = true;
    else press = null;
  });
  dialog.addEventListener('pointercancel', () => { press = null; });
  dialog.addEventListener('click', event => {
    const tapped = press?.released;
    press = null;
    if (!tapped || !event.detail || !canDismissBackdrop() || !isBackdrop(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    guardBackdropClick(event);
    close();
  });
  const markDirty = () => { if (backdrop === 'pristine') dirty = true; };
  form.addEventListener('input', markDirty, true);
  form.addEventListener('change', markDirty, true);
  form.addEventListener('click', event => {
    if (event.target.closest('button:not(#close):not(#submit)')) markDirty();
  }, true);

  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  dismiss.addEventListener('click', close);
  function ignoreRepeat(event) {
    if (event.detail < 2) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  // A save can close the dialog before a second click reaches the same point.
  // Catch both the focus-changing press and the click on the revealed page.
  submit.addEventListener('click', event => {
    if (event.detail !== 1) return;
    const captureOnce = {capture:true, once:true};
    dialog.ownerDocument.addEventListener('mousedown', ignoreRepeat, captureOnce);
    dialog.ownerDocument.addEventListener('click', ignoreRepeat, captureOnce);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!dialog.open || !save || saving) return;
    saving = true;
    const notifySaved = afterSave;
    try {
      save(new FormData(form));
      close();
    } catch (failure) {
      showError(failure.message);
      return;
    } finally {
      saving = false;
    }
    notifySaved?.();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const focused = dialog.ownerDocument.activeElement;
    const last = submit.hidden
      ? [...fields.querySelectorAll('button:not([hidden]):enabled')].at(-1) ?? dismiss
      : submit;
    if (event.shiftKey && (focused === dismiss || focused === title)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (focused === last || (submit.hidden && focused === error))) {
      event.preventDefault();
      dismiss.focus();
    }
  });

  return {open, openSheet, close, showError};
}
