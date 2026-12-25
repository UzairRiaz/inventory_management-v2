import React, { useEffect, useState } from 'react';

/** Offers a new version once it has downloaded. */
export default function UpdateBanner() {
  const [registration, setRegistration] = useState(null);

  useEffect(() => {
    const onReady = (event) => setRegistration(event.detail);
    window.addEventListener('app-update-ready', onReady);
    return () => window.removeEventListener('app-update-ready', onReady);
  }, []);

  if (!registration) return null;

  const update = () => {
    const worker = registration.waiting;
    if (!worker) {
      window.location.reload();
      return;
    }
    worker.addEventListener('statechange', (event) => {
      if (event.target.state === 'activated') window.location.reload();
    });
    worker.postMessage({ type: 'SKIP_WAITING' });
  };

  return (
    <div className="update-banner" role="status">
      <span>A new version is ready.</span>
      <button type="button" className="btn ghost" onClick={update}>Update</button>
    </div>
  );
}
