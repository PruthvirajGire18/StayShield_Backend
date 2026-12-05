const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { TIER_CONFIG, calculatePolicyPricing } = require('../src/services/pricingEngine');

describe('pricingEngine', () => {
  it('calculates base pricing for Standard apartment 3-night stay', () => {
    const result = calculatePolicyPricing(
      {
        coverageTier: 'Standard',
        propertyType: 'Apartment',
        hasPoolOrJacuzzi: false,
        estimatedContentsValue: 500000,
      },
      3
    );

    assert.equal(result.baseRate, TIER_CONFIG.Standard.baseRate);
    assert.equal(result.multiplier, 1);
    assert.equal(result.effectiveNightlyRate, 750);
    assert.equal(result.totalPremium, 2250);
    assert.equal(result.deductibleAmount, 0);
  });

  it('applies pool/jacuzzi, short-stay, and high-valuation multipliers', () => {
    const result = calculatePolicyPricing(
      {
        coverageTier: 'Premier',
        propertyType: 'Villa',
        hasPoolOrJacuzzi: true,
        estimatedContentsValue: 2500000,
      },
      2
    );

    // 1.3 (pool overrides Villa 1.2) * 1.15 (<=2 nights) * 1.25 (>20L) = 1.86875 -> 1.869
    assert.equal(result.multiplier, 1.869);
    assert.equal(result.effectiveNightlyRate, Number((1150 * 1.869).toFixed(2)));
    assert.equal(result.totalPremium, Number((result.effectiveNightlyRate * 2).toFixed(2)));
    assert.equal(result.liabilityLimit, 500000);
  });

  it('applies long-stay discount for 21+ nights', () => {
    const result = calculatePolicyPricing(
      {
        coverageTier: 'Essential',
        propertyType: 'Cabin',
        hasPoolOrJacuzzi: false,
        estimatedContentsValue: 900000,
      },
      21
    );

    // 1.1 (Cabin) * 0.85 (>=21 nights) * 1.1 (>8L) = 1.0285 -> 1.029
    assert.equal(result.multiplier, 1.029);
    assert.equal(result.deductibleAmount, 8000);
  });
});
