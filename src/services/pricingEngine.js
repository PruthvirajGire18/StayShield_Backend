const TIER_CONFIG = {
  Essential: { baseRate: 5, coverageLimit: 2500, liabilityLimit: 0, deductible: 100 },
  Standard: { baseRate: 9, coverageLimit: 10000, liabilityLimit: 0, deductible: 0 },
  Premier: { baseRate: 14, coverageLimit: 25000, liabilityLimit: 500000, deductible: 0 },
};

function calculatePolicyPricing(property, totalNights) {
  const tier = TIER_CONFIG[property.coverageTier] || TIER_CONFIG.Standard;

  // 1. Property Type Multiplier
  let propMultiplier = 1.0;
  if (property.propertyType === 'Townhouse' || property.propertyType === 'Cabin') propMultiplier = 1.1;
  else if (property.propertyType === 'Villa' || property.propertyType === 'House') propMultiplier = 1.2;

  if (property.hasPoolOrJacuzzi) propMultiplier = 1.3;

  // 2. Stay Duration Multiplier
  let durationMultiplier = 1.0;
  if (totalNights <= 2) durationMultiplier = 1.15;
  else if (totalNights >= 8 && totalNights <= 20) durationMultiplier = 0.95;
  else if (totalNights >= 21) durationMultiplier = 0.85;

  // 3. Asset Valuation Multiplier
  let valuationMultiplier = 1.0;
  if (property.estimatedContentsValue > 50000) valuationMultiplier = 1.2;
  else if (property.estimatedContentsValue > 15000) valuationMultiplier = 1.1;

  const multiplier = Number((propMultiplier * durationMultiplier * valuationMultiplier).toFixed(3));
  const effectiveNightlyRate = Number((tier.baseRate * multiplier).toFixed(2));
  const totalPremium = Number((effectiveNightlyRate * totalNights).toFixed(2));

  return {
    baseRate: tier.baseRate,
    coverageLimit: tier.coverageLimit,
    liabilityLimit: tier.liabilityLimit,
    deductibleAmount: tier.deductible,
    multiplier,
    effectiveNightlyRate,
    totalPremium,
  };
}

module.exports = { TIER_CONFIG, calculatePolicyPricing };