/** Saves a file made in the browser to the phone or computer. */
export function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Some phones read the file only after asking the user, so it stays available for a while.
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
