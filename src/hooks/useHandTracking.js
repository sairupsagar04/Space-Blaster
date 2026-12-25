import { useEffect, useRef, useState } from 'react';

// MediaPipe Hands via CDN scripts (the npm packages ship no bundler-friendly
// entry). Writes smoothed control state into a shared ref so the game loop
// never re-renders React at camera frame rate; only status changes set state.
export function useHandTracking(controlRef) {
  const videoRef = useRef(null);
  const [status, setStatus] = useState('loading'); // loading | active | denied | unavailable
  const [detected, setDetected] = useState(false);

  useEffect(() => {
    let camera = null;
    let hands = null;
    let cancelled = false;
    const smooth = { x: 0, y: 0 };

    const loadScript = (src) => new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });

    (async () => {
      try {
        await loadScript('https://cdn.jsdelivr.net/npm/@mediapipe/hands/hands.js');
        await loadScript('https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js');
        if (cancelled || !videoRef.current || !window.Hands || !window.Camera) {
          if (!cancelled) setStatus('unavailable');
          return;
        }
        hands = new window.Hands({
          locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
        });
        hands.setOptions({
          maxNumHands: 1,
          modelComplexity: 0,
          minDetectionConfidence: 0.55,
          minTrackingConfidence: 0.55,
        });
        hands.onResults((results) => {
          const lm = results.multiHandLandmarks?.[0];
          if (!lm) {
            controlRef.current.handActive = false;
            controlRef.current.handFiring = false;
            setDetected((d) => (d ? false : d));
            return;
          }
          const palm = lm[9];
          const thumb = lm[4];
          const index = lm[8];
          const pinch = Math.hypot(thumb.x - index.x, thumb.y - index.y);
          const targetX = -(palm.x * 2 - 1);
          const targetY = -(palm.y * 2 - 1);
          smooth.x += (targetX - smooth.x) * 0.45;
          smooth.y += (targetY - smooth.y) * 0.45;
          controlRef.current.handX = smooth.x;
          controlRef.current.handY = smooth.y;
          controlRef.current.handActive = true;
          // Hysteresis so firing does not flicker at the threshold.
          controlRef.current.handFiring = controlRef.current.handFiring ? pinch < 0.085 : pinch < 0.06;
          setDetected((d) => (d ? d : true));
        });
        let lastSend = 0;
        camera = new window.Camera(videoRef.current, {
          onFrame: async () => {
            // Cap inference at ~30fps; uncapped MediaPipe competed with
            // the render loop and hitched the game.
            const now = performance.now();
            if (now - lastSend < 33) return;
            lastSend = now;
            if (videoRef.current && hands) await hands.send({ image: videoRef.current });
          },
          width: 480,
          height: 360,
        });
        await camera.start();
        if (!cancelled) setStatus('active');
      } catch (err) {
        if (!cancelled) setStatus(err?.name === 'NotAllowedError' ? 'denied' : 'unavailable');
      }
    })();

    return () => {
      cancelled = true;
      try { camera?.stop(); } catch { /* already stopped */ }
      try { hands?.close(); } catch { /* already closed */ }
    };
  }, [controlRef]);

  return { videoRef, status, detected };
}
