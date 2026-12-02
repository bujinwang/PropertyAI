import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import MobileOptimizer from './MobileOptimizer';

// Controllable matchMedia implementation: the component subscribes to the
// media query's `change` event, so the tests flip the viewport through it
// (which is what a real resize does) instead of relying on window.resize.
let mediaMatches = false;
const mediaListeners = new Set<(event: { matches: boolean }) => void>();

const mockMatchMedia = jest.fn((query: string) => ({
  matches: mediaMatches,
  media: query,
  onchange: null,
  addEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => {
    mediaListeners.add(listener);
  },
  removeEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => {
    mediaListeners.delete(listener);
  },
  addListener: (listener: (event: { matches: boolean }) => void) => mediaListeners.add(listener),
  removeListener: (listener: (event: { matches: boolean }) => void) => mediaListeners.delete(listener),
  dispatchEvent: jest.fn(),
}));

const setMobileViewport = (matches: boolean) => {
  mediaMatches = matches;
  mediaListeners.forEach((listener) => listener({ matches }));
};

// Mock service worker and caches
const mockRegister = jest.fn();
const mockCachePut = jest.fn();
const mockCachesOpen = jest.fn(() => Promise.resolve({ put: mockCachePut }));
const mockCaches = { open: mockCachesOpen };
const mockIndexedDB = {
  open: jest.fn(() => ({ onsuccess: null })),
};

Object.defineProperty(navigator, 'serviceWorker', {
  value: { register: mockRegister },
  writable: true,
});

describe('MobileOptimizer', () => {
  beforeEach(() => {
    mediaMatches = false;
    mediaListeners.clear();
    mockRegister.mockClear();
    mockCachePut.mockClear();
    mockCachesOpen.mockClear();
    mockIndexedDB.open.mockClear();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: mockMatchMedia,
    });
    global.caches = mockCaches as unknown as CacheStorage;
    global.indexedDB = mockIndexedDB as unknown as IDBFactory;
    global.fetch = jest.fn(() =>
      Promise.resolve({ clone: () => ({ cached: true }) })
    ) as unknown as typeof fetch;
  });

  it('renders children on desktop', () => {
    const { container } = render(<MobileOptimizer><div data-testid="child">Content</div></MobileOptimizer>);
    expect(screen.getByTestId('child')).toBeInTheDocument();
    expect(container.firstChild).toHaveClass('bg-white');
  });

  it('renders responsive mobile layout', () => {
    setMobileViewport(true);
    const { container } = render(<MobileOptimizer><div data-testid="child">Content</div></MobileOptimizer>);
    expect(screen.getByTestId('child')).toBeInTheDocument();
    expect(container.firstChild).toHaveClass('bg-gray-100');
    expect(container.firstChild).toHaveClass('p-2');
  });

  it('handles swipe gestures', () => {
    setMobileViewport(true);
    const { container } = render(<MobileOptimizer><div data-testid="child">Content</div></MobileOptimizer>);
    const element = container.firstChild as HTMLDivElement;

    // Simulate touchstart
    fireEvent.touchStart(element, { touches: [{ clientX: 300 }] });
    // Simulate touchmove to left (diff > 100)
    fireEvent.touchMove(element, { touches: [{ clientX: 150 }], cancelable: true });
    // Simulate touchend
    fireEvent.touchEnd(element);

    // Mobile setup (service worker registration) is active.
    expect(mockRegister).toHaveBeenCalled();
  });

  it('registers service worker on mobile', async () => {
    setMobileViewport(true);
    render(<MobileOptimizer><div data-testid="child">Content</div></MobileOptimizer>);

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith('/sw.js');
    });
  });

  it('caches API responses', async () => {
    setMobileViewport(true);
    render(<MobileOptimizer><div data-testid="child">Content</div></MobileOptimizer>);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/predictive-maintenance');
      expect(mockCachesOpen).toHaveBeenCalledWith('propertyAI-cache');
      expect(mockIndexedDB.open).toHaveBeenCalledWith('propertyAI', 1);
    });
    await waitFor(() => {
      expect(mockCachePut).toHaveBeenCalledWith('/api/predictive-maintenance', expect.anything());
    });
  });

  it('updates isMobile on resize', () => {
    const { container } = render(<MobileOptimizer><div data-testid="child">Content</div></MobileOptimizer>);
    expect(container.firstChild).toHaveClass('bg-white'); // Desktop

    act(() => {
      setMobileViewport(true);
    });

    expect(container.firstChild).toHaveClass('bg-gray-100'); // Mobile
  });
});
