import type { Metadata } from 'next';
import { Archivo, Questrial } from 'next/font/google';
import './globals.css';
import { CartProvider } from '@/components/cart/cart-context';
import { StoreFooter } from '@/components/brand/footer';
import { SupportWidget } from '@/components/brand/support-widget';
import { Navbar } from '@/components/layout/navbar';
import { getRequestSession, isSandboxEnabled } from '@/lib/http';

const archivo = Archivo({
  subsets: ['latin'],
  weight: ['600', '700', '800'],
  variable: '--font-heading',
  display: 'swap',
});

const questrial = Questrial({
  subsets: ['latin'],
  weight: ['400'],
  variable: '--font-body',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'PC Tienda y Reparación | Todo en Cómputo, Armado a Medida y Taller',
  description:
    'Componentes de hardware en México (MXN), armado de PC con compatibilidad garantizada, inventario local en sucursales Centro, dropshipping nacional y taller certificado.',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const initialSession = await getRequestSession();
  const sandboxMode = isSandboxEnabled();

  return (
    <html lang="es-MX" className={`${archivo.variable} ${questrial.variable}`}>
      <body className="min-h-screen flex flex-col bg-[#eff0f5] text-[#0e1b4d]">
        <CartProvider>
          <Navbar initialSession={initialSession} sandboxMode={sandboxMode} />
          <main className="flex-1 w-full">{children}</main>
          <StoreFooter />
          <SupportWidget />
        </CartProvider>
      </body>
    </html>
  );
}
