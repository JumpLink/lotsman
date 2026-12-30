export function build({ Adw, onMessage }) {
  const kept = [];
  onMessage((data) => {
    if (data === 'hang') for (;;);
    if (data === 'eat' || data === 'eat slowly')
      setInterval(() => kept.push(new Uint8Array(32 << 20).fill(kept.length + 1)), data === 'eat' ? 20 : 250);
  });
  return new Adw.StatusPage({ title: 'Waiting' });
}
