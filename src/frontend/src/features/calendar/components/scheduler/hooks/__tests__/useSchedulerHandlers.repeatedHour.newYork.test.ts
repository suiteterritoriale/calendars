import { describeRepeatedHourSplit } from "./repeated-hour-split";

vi.hoisted(() => vi.stubEnv("TZ", "America/New_York"));
vi.mock("@/features/auth/Auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/ui/components/toaster/Toaster", () => ({
  addErrorToast: vi.fn(),
  addSuccessToast: vi.fn(),
}));

afterAll(() => {
  vi.unstubAllEnvs();
});

describeRepeatedHourSplit("America/New_York", {
  times: ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"],
  until: "20261031T235959Z",
  afterHour: "2026-11-01T10:00:00",
});
