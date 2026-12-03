import {
  ValidationError,
  type FraudAction,
  type FraudRiskLevel,
} from '../contracts/index.js';
import {
  evaluateHardwareFraudRules,
  FraudEvaluationInputSchema,
  type FraudEvaluationInput,
} from './fraud-rules.js';

export interface FraudDecision {
  score: number;
  riskLevel: FraudRiskLevel;
  triggeredRules: string[];
  action: FraudAction;
}

/**
 * Motor antifraude pre-despacho para hardware PC (R-SEC-05).
 * Score >= 60 bloquea el despacho automático al mayorista (HOLD_FOR_MANUAL_REVIEW).
 */
export async function evaluateOrderFraudRisk(
  rawSnapshot: FraudEvaluationInput
): Promise<FraudDecision> {
  const parsed = FraudEvaluationInputSchema.safeParse(rawSnapshot);
  if (!parsed.success) {
    throw new ValidationError('Snapshot de evaluación antifraude inválido', {
      issues: parsed.error.issues,
    });
  }

  const hits = evaluateHardwareFraudRules(parsed.data);
  const rawScore = hits.reduce((sum, hit) => sum + hit.points, 0);
  const score = Math.min(100, rawScore);
  const triggeredRules = hits.map((hit) => hit.ruleId);

  let riskLevel: FraudRiskLevel = 'LOW';
  let action: FraudAction = 'AUTO_APPROVE';

  if (score >= 60) {
    riskLevel = 'HIGH';
    action = 'HOLD_FOR_MANUAL_REVIEW';
  } else if (score >= 30) {
    riskLevel = 'MEDIUM';
    action = 'REQUIRE_3DS';
  }

  return {
    score,
    riskLevel,
    triggeredRules,
    action,
  };
}
