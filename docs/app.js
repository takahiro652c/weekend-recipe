// 今日の料理を開き、買い物のチェックを端末に保存する
const now = new Date();
const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
const dish = document.querySelector(`.dish[data-date="${today}"]`);
if (dish) {
  dish.open = true;
  dish.classList.add('today');
}

const boxes = [...document.querySelectorAll('input[data-key]')];
// localStorage が使えない環境でも画面が動くようにする
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, on) { try { if (on) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch {} },
};
for (const box of boxes) {
  box.checked = store.get(box.dataset.key) === '1';
  box.addEventListener('change', () => {
    store.set(box.dataset.key, box.checked);
    for (const other of boxes) if (other.dataset.key === box.dataset.key) other.checked = box.checked;
  });
}
const dialog = document.getElementById('confirm');
let target = null;
for (const button of document.querySelectorAll('.clear')) {
  button.addEventListener('click', () => {
    target = button.closest('section');
    document.getElementById('confirm-text').textContent = `「${target.querySelector('h2').textContent}」のチェックをすべて外しますか？`;
    // Escで閉じると前回の値が残るため、開く前に消す
    dialog.returnValue = '';
    dialog.showModal();
  });
}
dialog.addEventListener('close', () => {
  if (dialog.returnValue !== 'ok') return;
  for (const box of target.querySelectorAll('input[data-key]')) {
    box.checked = false;
    store.set(box.dataset.key, false);
  }
});
