// Same faces as Sai: Onest for UI text, Geist Mono for code and numbers.
import onestUrl from '../assets/fonts/Onest-Variable.woff2?url';
import geistMonoUrl from '../assets/fonts/GeistMono-Variable.woff2?url';

const style = document.createElement('style');
style.textContent = `
@font-face { font-family: 'Onest'; src: url('${onestUrl}') format('woff2-variations'); font-weight: 100 900; font-display: swap; }
@font-face { font-family: 'Geist Mono'; src: url('${geistMonoUrl}') format('woff2'); font-weight: 100 900; font-display: swap; }
`;
document.head.prepend(style);
