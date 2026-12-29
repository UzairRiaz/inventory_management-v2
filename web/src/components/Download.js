import React, { useState } from 'react';
import { downloadFile } from '../utils/download';
import { ErrorNote } from './Feedback';
import { Icon } from './Icon';

/** Makes a PDF on this device and saves it. `make` returns { file, name }. */
export function DownloadButton({ label, make }) {
  const [state, setState] = useState('ready');

  const download = async () => {
    setState('busy');
    try {
      const { file, name } = await make();
      downloadFile(file, name);
      setState('ready');
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      <button type="button" className="btn" onClick={download} disabled={state === 'busy'}>
        <Icon name="download" size={18} />{state === 'busy' ? 'Preparing…' : label}
      </button>
      {state === 'failed' ? <ErrorNote message="The PDF could not be made. Check your connection and try again." /> : null}
    </>
  );
}
