import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CunninghamProvider } from "@gouvfr-lasuite/ui-components";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";

import type { ApiConfig } from "@/features/api/types";
import { ConfigContext } from "@/features/config/ConfigProvider";
import { HomePage } from "../HomePage";

vi.mock("@/features/ui/components/logo", () => ({ DynamicCalendarLogo: () => null }));
vi.mock("@/hooks/useThemeCustomization", () => ({ useThemeCustomization: () => ({}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const renderButtons = async (moreLink?: string | null) => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: {} });
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CunninghamProvider>
          <ConfigContext.Provider value={{ config: { FRONTEND_MORE_LINK: moreLink } as ApiConfig }}>
            <HomePage />
          </ConfigContext.Provider>
        </CunninghamProvider>
      </I18nextProvider>,
    ),
  );
  return [...container.querySelectorAll(".c__hero__buttons > div > *")];
};

describe("HomePage", () => {
  it.each([undefined, null, ""])("hides the more button when the link is %j", async (moreLink) => {
    const buttons = await renderButtons(moreLink);

    expect(buttons.map((button) => button.textContent)).toEqual(["home.main_button"]);
  });

  it("shows the more button when the link has a value", async () => {
    const buttons = await renderButtons("https://example.com/more");

    expect(buttons.map((button) => button.textContent)).toEqual(["home.main_button", "home.more"]);
    expect(buttons[1].getAttribute("href")).toBe("https://example.com/more");
  });
});
