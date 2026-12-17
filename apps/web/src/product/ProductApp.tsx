import { useEffect } from "react";

import { FiberDialogHost } from "./components/FiberDialogHost";
import { SiteFooter } from "./components/SiteFooter";
import { SiteHeader } from "./components/SiteHeader";
import { RouterProvider, useRouter } from "./router";
import { AppProvider } from "./store/AppStore";
import { AuthPage } from "./pages/AuthPage";
import { CheckoutPage } from "./pages/CheckoutPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DiscoverPage } from "./pages/DiscoverPage";
import { EventDetailPage } from "./pages/EventDetailPage";
import { EventEditorPage } from "./pages/EventEditorPage";
import { EventManagePage } from "./pages/EventManagePage";
import { FiberChannelPage } from "./pages/FiberChannelPage";
import { LandingPage } from "./pages/LandingPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PaymentPage } from "./pages/PaymentPage";
import { ScannerPage } from "./pages/ScannerPage";
import { TicketPage } from "./pages/TicketPage";
import { WalletPage } from "./pages/WalletPage";

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function RouteView() {
  const { pathname } = useRouter();
  const clean = pathname.replace(/\/+$/, "") || "/";
  const segments = clean.split("/").filter(Boolean).map(safeDecode);

  if (clean === "/") return <LandingPage />;
  if (clean === "/discover") return <DiscoverPage />;

  if (segments[0] === "events" && segments.length === 2 && segments[1]) {
    return <EventDetailPage slug={segments[1]} />;
  }
  if (segments[0] === "checkout" && segments.length === 2 && segments[1]) {
    return <CheckoutPage slug={segments[1]} />;
  }
  if (segments[0] === "pay" && segments[1]) {
    return <PaymentPage orderId={segments[1]} />;
  }

  if (clean === "/login") return <AuthPage mode="login" />;
  if (clean === "/signup") return <AuthPage mode="signup" />;

  if (clean === "/fiber") return <FiberChannelPage />;
  if (clean === "/wallet") return <WalletPage />;
  if (segments[0] === "tickets" && segments[1]) {
    return <TicketPage ticketId={segments[1]} />;
  }

  if (clean === "/dashboard") return <DashboardPage />;
  if (segments[0] === "dashboard" && segments[1] === "events") {
    if (segments[2] === "new" && segments.length === 3) {
      return <EventEditorPage />;
    }
    if (segments[2] && segments[3] === "edit") {
      return <EventEditorPage eventId={segments[2]} />;
    }
    if (segments[2] && (segments[3] === "manage" || segments.length === 3)) {
      return <EventManagePage eventId={segments[2]} />;
    }
  }

  if (clean === "/scan") return <ScannerPage />;

  return <NotFoundPage />;
}

function Shell() {
  const { pathname } = useRouter();
  const clean = pathname.replace(/\/+$/, "") || "/";
  const chromeless = clean === "/scan" || clean.startsWith("/pay/");
  const withFooter =
    clean === "/" ||
    clean === "/discover" ||
    clean.startsWith("/events/") ||
    clean === "/404";

  useEffect(() => {
    if (!window.location.hash) {
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    }
  }, [pathname]);

  return (
    <div className={chromeless ? "app-root app-root-chromeless" : "app-root"}>
      {!chromeless && <SiteHeader />}
      <main className="app-main">
        <RouteView />
      </main>
      {!chromeless && withFooter && <SiteFooter />}
    </div>
  );
}

export function ProductApp() {
  return (
    <RouterProvider>
      <AppProvider>
        <Shell />
        <FiberDialogHost />
      </AppProvider>
    </RouterProvider>
  );
}
