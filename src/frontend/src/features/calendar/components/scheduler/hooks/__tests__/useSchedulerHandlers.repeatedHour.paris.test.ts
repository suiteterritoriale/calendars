import { describeRepeatedHourSplit } from "./repeated-hour-split";

vi.hoisted(() => vi.stubEnv("TZ", "Europe/Paris"));
vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

afterAll(() => {
  vi.unstubAllEnvs();
});

describeRepeatedHourSplit("Europe/Paris", {
  times: ["2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z"],
  until: "20261024T235959Z",
  afterHour: "2026-10-25T16:00:00",
});
