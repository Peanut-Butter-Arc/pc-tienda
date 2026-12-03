'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { CartItemInput } from '@/lib/contracts';

const CART_STORAGE_KEY = 'pc_tienda_cart_v1';

interface CartContextValue {
  items: CartItemInput[];
  totalCount: number;
  isHydrated: boolean;
  addItem: (productId: string, quantity?: number, buildGroupId?: string) => void;
  addItems: (newItems: CartItemInput[]) => void;
  updateQuantity: (productId: string, quantity: number, buildGroupId?: string) => void;
  removeItem: (productId: string, buildGroupId?: string) => void;
  clearCart: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

/**
 * R-ARCH-03: El carrito en el navegador SOLO guarda { productId, quantity, buildGroupId }.
 * Jamás almacena precios, totales ni descuentos; el servidor siempre recalcula todo.
 */
export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItemInput[]>([]);
  const [isHydrated, setIsHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CART_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (x): x is CartItemInput =>
              typeof x === 'object' &&
              x !== null &&
              typeof (x as CartItemInput).productId === 'string' &&
              typeof (x as CartItemInput).quantity === 'number' &&
              (x as CartItemInput).quantity >= 1
          );
          setItems(valid);
        }
      }
    } catch {
      // Ignorar localStorage corrupto
    } finally {
      setIsHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!isHydrated) return;
    try {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignorar errores de cuota
    }
  }, [items, isHydrated]);

  const addItem = useCallback((productId: string, quantity = 1, buildGroupId?: string) => {
    setItems((prev) => {
      const idx = prev.findIndex(
        (i) => i.productId === productId && i.buildGroupId === buildGroupId
      );
      if (idx >= 0) {
        return prev.map((item, i) =>
          i === idx ? { ...item, quantity: Math.min(20, item.quantity + quantity) } : item
        );
      }
      return [...prev, { productId, quantity, buildGroupId }];
    });
  }, []);

  const addItems = useCallback((newItems: CartItemInput[]) => {
    setItems((prev) => {
      const next = [...prev];
      for (const incoming of newItems) {
        const idx = next.findIndex(
          (i) =>
            i.productId === incoming.productId && i.buildGroupId === incoming.buildGroupId
        );
        if (idx >= 0 && next[idx]) {
          next[idx] = {
            ...next[idx],
            quantity: Math.min(20, next[idx].quantity + incoming.quantity),
          };
        } else {
          next.push(incoming);
        }
      }
      return next;
    });
  }, []);

  const updateQuantity = useCallback(
    (productId: string, quantity: number, buildGroupId?: string) => {
      setItems((prev) => {
        if (quantity <= 0) {
          return prev.filter(
            (i) => !(i.productId === productId && i.buildGroupId === buildGroupId)
          );
        }
        return prev.map((i) =>
          i.productId === productId && i.buildGroupId === buildGroupId
            ? { ...i, quantity: Math.min(20, quantity) }
            : i
        );
      });
    },
    []
  );

  const removeItem = useCallback((productId: string, buildGroupId?: string) => {
    setItems((prev) =>
      prev.filter((i) => !(i.productId === productId && i.buildGroupId === buildGroupId))
    );
  }, []);

  const clearCart = useCallback(() => {
    setItems([]);
  }, []);

  const totalCount = items.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <CartContext.Provider
      value={{
        items,
        totalCount,
        isHydrated,
        addItem,
        addItems,
        updateQuantity,
        removeItem,
        clearCart,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error('useCart debe usarse dentro de CartProvider');
  }
  return ctx;
}
