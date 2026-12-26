import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'FrostVoice — Real-Time Audio to Transcript | Developed by Vignesh Parmar',
  description:
    'Modern real-time audio-to-transcript Next.js web app with a pure liquid glass winter UI. Developed by Vignesh Parmar.',
  authors: [{ name: 'Vignesh Parmar' }],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="pearl" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
