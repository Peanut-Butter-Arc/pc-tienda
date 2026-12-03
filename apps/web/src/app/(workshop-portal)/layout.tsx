export default function WorkshopPortalLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="mx-auto w-full max-w-[1260px] px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      {children}
    </div>
  );
}
