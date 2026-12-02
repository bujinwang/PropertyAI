import React, { useState, useEffect, ReactNode, useRef } from 'react';

interface MobileOptimizerProps {
  children: ReactNode;
}

const MobileOptimizer: React.FC<MobileOptimizerProps> = ({ children }) => {
  const [isMobile, setIsMobile] = useState(false);
  const [startX, setStartX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Proper media query hook
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 768px)');
    setIsMobile(mediaQuery.matches);

    const handleChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  // Run the mobile-only setup (service worker + response caching) whenever the
  // viewport becomes mobile. Without this effect `handleCache` was dead code
  // and none of the offline behaviour was ever activated.
  //
  // Deliberately keyed on `isMobile` only: `handleCache` is stable for this
  // purpose, so re-running on every render would be wrong. The dashboard ESLint
  // config does not load `eslint-plugin-react-hooks`, so a disable directive
  // here referenced a rule that does not exist and failed the lint gate.
  useEffect(() => {
    if (!isMobile) return;
    void handleCache(undefined);
  }, [isMobile]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const handleTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      setStartX(touch.clientX);
      setIsSwiping(true);
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isSwiping) return;
      e.preventDefault();
      const touch = e.touches[0];
      const currentX = touch.clientX;
      const diff = startX - currentX;

      if (Math.abs(diff) > 100) {
        // Swipe left: next, right: back
        if (diff > 0) {
          // Swipe left - next action
          console.log('Swipe left - Navigate next');
        } else {
          // Swipe right - back action
          console.log('Swipe right - Navigate back');
        }
        setIsSwiping(false);
      }
    };

    const handleTouchEnd = () => {
      setIsSwiping(false);
    };

    element.addEventListener('touchstart', handleTouchStart);
    element.addEventListener('touchmove', handleTouchMove, { passive: false });
    element.addEventListener('touchend', handleTouchEnd);

    return () => {
      element.removeEventListener('touchstart', handleTouchStart);
      element.removeEventListener('touchmove', handleTouchMove);
      element.removeEventListener('touchend', handleTouchEnd);
    };
  }, [startX, isSwiping]);

  // Caching logic (from previous)
  const handleCache = async (data: any) => {
    if (!isMobile) return;

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js');
    }

    // Basic caching with the Cache API, when the browser provides it.
    if (typeof caches !== 'undefined') {
      caches.open('propertyAI-cache').then(cache => {
        // Cache example API response (integrate with actual fetches in children)
        fetch('/api/predictive-maintenance')
          .then(response => response.clone())
          .then(res => {
            cache.put('/api/predictive-maintenance', res);
          })
          .catch(() => {
            // Caching is best-effort; a failed request must not break the UI.
          });
      });
    }

    // IndexedDB caching, when available.
    if (typeof indexedDB !== 'undefined') {
      const request = indexedDB.open('propertyAI', 1);
      request.onsuccess = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        const transaction = db.transaction(['cache'], 'readwrite');
        const store = transaction.objectStore('cache');
        store.put(data, 'dashboardData');
      };
    }
  };

  return (
    <div ref={ref} className={`min-h-screen ${isMobile ? 'bg-gray-100 p-2' : 'bg-white'}`}>
      {isMobile ? (
        <div className="container mx-auto">
          <div className="grid grid-cols-1 gap-4 p-4">
            {children}
          </div>
        </div>
      ) : (
        <div className="container mx-auto p-6">
          {children}
        </div>
      )}
    </div>
  );
};

export default MobileOptimizer;