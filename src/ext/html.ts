import { randomBytes } from 'crypto';
import * as vscode from 'vscode';

export function page(webview: vscode.Webview, extensionUri: vscode.Uri, styles: string[], script: string | undefined, body: string): string {
  const nonce = randomBytes(16).toString('base64');
  const uri = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', file));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
${styles.map((s) => `<link rel="stylesheet" href="${uri(s)}">`).join('\n')}
</head><body>${body}
${script ? `<script nonce="${nonce}" src="${uri(script)}"></script>` : ''}
</body></html>`;
}

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
