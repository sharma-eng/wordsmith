// Set the palette before CSS/paint, including returning visitors and OS theme.
(() => {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem('spoken-canvas:theme');
  } catch {}
  const mode = ['light', 'dark'].includes(saved || '')
    ? saved!
    : matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  document.documentElement.dataset.theme = mode;
  try {
    if (localStorage.getItem('davinci:onboarding-complete') !== 'yes')
      document.documentElement.dataset.onboarding = 'pending';
  } catch {}
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', mode === 'dark' ? '#151b1e' : '#f7f5f0');
})();
