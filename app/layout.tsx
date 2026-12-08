import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { PWA_THEME_COLOR } from "@/lib/pwa-icon";
import "./globals.css";
import { NativeAppBridge } from "@/components/NativeAppBridge";
import { XPixelPendingFlush } from "@/components/XPixelPendingFlush";
import { readXPixelConfig } from "@/lib/x-pixel";
import { NATIVE_UA_TOKEN } from "@/lib/native-app-shared";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "EstimateAce | Professional Estimating & Invoicing",
  description: "Fast, accurate contractor estimates and invoices with AI pricing, photos, payments, and reporting.",
  applicationName: "EstimateAce",
  appleWebApp: {
    capable: true,
    title: "EstimateAce",
    statusBarStyle: "default",
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  themeColor: PWA_THEME_COLOR,
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

const { pixelId: X_PIXEL_ID } = readXPixelConfig();

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      suppressHydrationWarning
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {/* Store app (Capacitor) detection before paint: tags <html> for safe-area CSS. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(/\\b${NATIVE_UA_TOKEN}\\b/.test(navigator.userAgent)||(window.Capacitor&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform())){document.documentElement.classList.add('native-app')}}catch(e){}`,
          }}
        />
        {/* Meta pixel: website only. Not loaded inside the iOS / Android app (no tracking there). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `if(!document.documentElement.classList.contains('native-app')){!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','3714943865320390');fbq('track','PageView');}`,
          }}
        />
        <noscript>
          <img
            height="1"
            width="1"
            style={{ display: "none" }}
            src="https://www.facebook.com/tr?id=3714943865320390&ev=PageView&noscript=1"
            alt=""
          />
        </noscript>
        {/* X pixel base tag: plain inline <script> in <head> so the twq stub exists and
            uwt.js starts loading while the HTML is parsed (next/script afterInteractive
            only ran it after hydration). Website only, and only when a pixel id is
            configured. Built-in default is rl081; NEXT_PUBLIC_X_PIXEL_DISABLED=1 or an
            empty NEXT_PUBLIC_X_PIXEL_ID turns it off. Not loaded inside the iOS / Android
            app (same native-app guard as the Meta pixel). */}
        {X_PIXEL_ID ? (
          <script
            id="x-pixel"
            dangerouslySetInnerHTML={{
              __html: `if(!document.documentElement.classList.contains('native-app')){!function(e,t,n,s,u,a){e.twq||(s=e.twq=function(){s.exe?s.exe.apply(s,arguments):s.queue.push(arguments);},s.version='1.1',s.queue=[],u=t.createElement(n),u.async=!0,u.src='https://static.ads-twitter.com/uwt.js',a=t.getElementsByTagName(n)[0],a.parentNode.insertBefore(u,a))}(window,document,'script');twq('config',${JSON.stringify(X_PIXEL_ID)});}`,
            }}
          />
        ) : null}
      </head>
      <body className="min-h-full flex flex-col bg-[#ffffff]">
        {children}
        <NativeAppBridge />
        <XPixelPendingFlush />
      </body>
    </html>
  );
}
