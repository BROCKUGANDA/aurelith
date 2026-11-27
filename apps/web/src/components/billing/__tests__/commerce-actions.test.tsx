import { describe, expect, it } from "vitest";
import { resolveStripeRedirectUrl } from "../commerce-actions";

describe("Stripe redirect validation", () => {
  it.each([
    "https://checkout.stripe.com/c/pay/cs_test_123",
    "https://billing.stripe.com/p/session/test",
    "https://connect.stripe.com/session/test",
  ])("allows an HTTPS Stripe origin: %s", (url) => {
    expect(resolveStripeRedirectUrl(url)).toBe(url);
  });

  it.each([
    "http://checkout.stripe.com/c/pay/cs_test_123",
    "https://checkout.stripe.com.evil.example/c/pay/cs_test_123",
    "https://checkout.stripe.com@evil.example/c/pay/cs_test_123",
    "https://evil.example/?next=https://checkout.stripe.com",
    "https://checkout.stripe.com:444/c/pay/cs_test_123",
    "javascript:alert(1)",
    "not a URL",
  ])("rejects an unsafe redirect before navigation: %s", (url) => {
    expect(resolveStripeRedirectUrl(url)).toBeNull();
  });
});
