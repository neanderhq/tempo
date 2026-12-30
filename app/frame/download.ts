import { apiDownload } from '../lib/client-api';

/** Saves an answer of the server as a file on this computer. */
export async function download(url: string, init?: RequestInit) {
  const { blob, filename } = await apiDownload(url, init), link = document.createElement('a');
  link.href = URL.createObjectURL(blob); link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
