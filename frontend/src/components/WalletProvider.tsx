'use client';

import { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';

interface PhantomProvider {
  isPhantom?: boolean;
  publicKey?: { toString: () => string };
  connect: () => Promise<{ publicKey: { toString: () => string } }>;
  disconnect: () => Promise<void>;
  on: (event: string, callback: (...args: any[]) => void) => void;
  off: (event: string, callback: (...args: any[]) => void) => void;
}

interface WalletContextType {
  connected: boolean;
  publicKey: string | null;
  connecting: boolean;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
}

const WalletContext = createContext<WalletContextType>({
  connected: false,
  publicKey: null,
  connecting: false,
  connect: async () => {},
  disconnect: async () => {},
});

export const useWallet = () => useContext(WalletContext);

const getProvider = (): PhantomProvider | null => {
  if (typeof window !== 'undefined') {
    const provider = (window as any)?.phantom?.solana;
    if (provider?.isPhantom) {
      return provider;
    }
  }
  return null;
};

export function WalletProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  // Check if already connected on mount
  useEffect(() => {
    const provider = getProvider();
    if (provider?.publicKey) {
      setPublicKey(provider.publicKey.toString());
      setConnected(true);
    }

    // Listen for account changes
    const handleAccountChanged = (newPublicKey: { toString: () => string } | null) => {
      if (newPublicKey) {
        setPublicKey(newPublicKey.toString());
        setConnected(true);
      } else {
        setPublicKey(null);
        setConnected(false);
      }
    };

    provider?.on('accountChanged', handleAccountChanged);

    return () => {
      provider?.off('accountChanged', handleAccountChanged);
    };
  }, []);

  const connect = useCallback(async () => {
    const provider = getProvider();
    
    if (!provider) {
      window.open('https://phantom.app/', '_blank');
      return;
    }

    try {
      setConnecting(true);
      const response = await provider.connect();
      setPublicKey(response.publicKey.toString());
      setConnected(true);
    } catch (error) {
      console.error('Failed to connect:', error);
    } finally {
      setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(async () => {
    const provider = getProvider();
    
    try {
      await provider?.disconnect();
      setPublicKey(null);
      setConnected(false);
    } catch (error) {
      console.error('Failed to disconnect:', error);
    }
  }, []);

  return (
    <WalletContext.Provider value={{ connected, publicKey, connecting, connect, disconnect }}>
      {children}
    </WalletContext.Provider>
  );
}

// Wallet button component
export function WalletButton() {
  const { connected, publicKey, connecting, connect, disconnect } = useWallet();

  const truncateAddress = (address: string) => {
    return `${address.slice(0, 4)}...${address.slice(-4)}`;
  };

  if (connected && publicKey) {
    return (
      <div className="flex items-center gap-2">
        <div className="bg-purple-600/20 border border-purple-500/50 rounded-lg px-3 py-1.5 text-sm">
          <span className="text-purple-300">👻</span>
          <span className="ml-2 text-purple-200 font-mono">{truncateAddress(publicKey)}</span>
        </div>
        <button
          onClick={disconnect}
          className="bg-gray-700 hover:bg-gray-600 text-gray-300 px-3 py-1.5 rounded-lg text-sm transition"
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <button
      onClick={connect}
      disabled={connecting}
      className="bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 disabled:opacity-50 px-4 py-2 rounded-lg font-bold text-sm transition flex items-center gap-2"
    >
      {connecting ? (
        <>
          <span className="animate-spin">⏳</span>
          Connecting...
        </>
      ) : (
        <>
          <span>👻</span>
          Connect Phantom
        </>
      )}
    </button>
  );
}
