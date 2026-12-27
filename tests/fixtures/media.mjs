// Stand-ins and small synthetic files for the media tests.
import {spawn} from 'node:child_process';

/** The part of the Host's subprocess service that programs.mjs uses, on node:child_process. */
export const subprocess = {spawn({argv, cwd, env, signal}) {
  const child = spawn(argv[0], argv.slice(1), {cwd, env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'pipe']}); let said = '';
  child.stderr.on('data', chunk => { said = (said + chunk).slice(-8192); });
  const terminate = () => child.kill('SIGKILL'); signal?.addEventListener('abort', terminate, {once: true});
  return {stdout: child.stdout, terminate, collected: {stderr: {readFrom: () => ({text: said})}}, done: new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (exitCode, sig) => resolve({exitCode, signal: sig})); })};
}};

/** A PDF with one line of ASCII text per page; '' gives a page without text. */
export function pdf(lines) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [i, line] of lines.entries()) {
    const stream = line ? `BT /F1 18 Tf 40 700 Td (${line}) Tj ET` : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let out = '%PDF-1.4\n'; const at = objects.map((body, i) => { const start = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; }), table = out.length;
  return Buffer.from(out + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`, 'latin1');
}
