/**
 * PROBLEM GENERATOR (Template-Based)
 *
 * Generates infinite variety of problems with known IRT parameters.
 *
 * PHILOSOPHY:
 * - Templates provide structure and predictable difficulty
 * - Randomization provides variety
 * - IRT parameters are pre-calibrated based on template complexity
 *
 * @module problemGenerator
 */

// ===========================================================================
// UTILITY FUNCTIONS
// ===========================================================================

function random(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomChoice(array) {
  return array[Math.floor(Math.random() * array.length)];
}

function gcd(a, b) {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

// ===========================================================================
// PROBLEM TEMPLATES
// ===========================================================================

const TEMPLATES = {
  // =========================================================================
  // INTEGER OPERATIONS
  // =========================================================================

  'integer-addition': {
    skillId: 'integer-addition',
    baseDifficulty: -0.5,
    baseDiscrimination: 1.2,

    generate: (targetDifficulty = -0.5) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > -0.3;
      const useLargeNumbers = targetDifficulty > 0.2;

      // Scale number ranges based on difficulty
      const maxNum = Math.max(5, Math.min(20, Math.floor(10 + targetDifficulty * 10)));

      const a = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const b = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const answer = a + b;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (useNegatives) difficulty += 0.15;
      if (Math.abs(a) > 15 || Math.abs(b) > 15) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${a} + ${b}`,
        answer,
        difficulty,
        discrimination: 1.2,
        estimatedTime: 8
      };
    }
  },

  'integer-subtraction': {
    skillId: 'integer-subtraction',
    baseDifficulty: -0.3,
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = -0.3) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > 0;
      const maxNum = Math.max(5, Math.min(30, Math.floor(12 + targetDifficulty * 10)));

      const a = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const b = useNegatives ? random(-maxNum, maxNum) : random(1, Math.min(maxNum, 20));
      const answer = a - b;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (useNegatives) difficulty += 0.2;
      if (a < b) difficulty += 0.15;  // Negative result harder

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${a} - ${b}`,
        answer,
        difficulty,
        discrimination: 1.3,
        estimatedTime: 10
      };
    }
  },

  'integer-multiplication': {
    skillId: 'integer-all-operations',
    baseDifficulty: 0.0,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 0.0) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > 0.3;
      const useLargeNumbers = targetDifficulty > 0.8;

      // Scale factor ranges based on difficulty
      const maxFactor = useLargeNumbers ? 15 : Math.max(6, Math.min(12, Math.floor(8 + targetDifficulty * 4)));
      let a = random(2, maxFactor);
      let b = random(2, maxFactor);

      if (useNegatives) {
        if (Math.random() < 0.5) a = -a;
        if (Math.random() < 0.5) b = -b;
      }

      const answer = a * b;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (useNegatives) difficulty += 0.2;
      if (useLargeNumbers) difficulty += 0.15;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${a} × ${b}`,
        answer,
        difficulty,
        discrimination: 1.4,
        estimatedTime: 10
      };
    }
  },

  // =========================================================================
  // ONE-STEP EQUATIONS
  // =========================================================================

  'one-step-addition': {
    skillId: 'one-step-equations-addition',
    baseDifficulty: 0.2,
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = 0.2) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > 0.5;
      const variable = randomChoice(['x', 'y', 'n', 'm', 't']);

      // Scale number ranges based on difficulty (-1.0 to 2.0 range)
      const maxNum = Math.max(5, Math.min(20, Math.floor(10 + targetDifficulty * 5)));

      const constant = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const answer = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const sum = answer + constant;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (constant < 0) difficulty += 0.15;
      if (sum < 0) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${variable} + ${constant} = ${sum}`,
        answer,
        difficulty,
        discrimination: 1.3,
        estimatedTime: 15
      };
    }
  },

  'one-step-subtraction': {
    skillId: 'one-step-equations-addition',
    baseDifficulty: 0.3,
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = 0.3) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > 0.6;
      const variable = randomChoice(['x', 'y', 'n', 'm']);

      // Scale number ranges based on difficulty
      const maxNum = Math.max(5, Math.min(20, Math.floor(10 + targetDifficulty * 5)));

      const constant = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const answer = useNegatives ? random(-maxNum, maxNum) : random(1, maxNum);
      const result = answer - constant;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (constant < 0) difficulty += 0.15;
      if (result < 0) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${variable} - ${constant} = ${result}`,
        answer,
        difficulty,
        discrimination: 1.3,
        estimatedTime: 15
      };
    }
  },

  'one-step-multiplication': {
    skillId: 'one-step-equations-multiplication',
    baseDifficulty: 0.5,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 0.5) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > 0.8;
      const variable = randomChoice(['x', 'y', 'n']);

      // Scale coefficient ranges based on difficulty
      const maxCoeff = Math.max(3, Math.min(10, Math.floor(5 + targetDifficulty * 3)));
      let coeff = random(2, maxCoeff);
      let answer = random(1, Math.max(6, Math.min(12, Math.floor(8 + targetDifficulty * 2))));

      if (useNegatives && Math.random() < 0.5) {
        coeff = -coeff;
      }

      const result = coeff * answer;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (coeff < 0) difficulty += 0.15;
      if (Math.abs(coeff) > 6) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${coeff}${variable} = ${result}`,
        answer,
        difficulty,
        discrimination: 1.4,
        estimatedTime: 20
      };
    }
  },

  'one-step-division': {
    skillId: 'one-step-equations-multiplication',
    baseDifficulty: 0.6,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 0.6) => {
      const variable = randomChoice(['x', 'y', 'n']);

      // Scale divisor ranges based on difficulty
      const maxDivisor = Math.max(3, Math.min(10, Math.floor(5 + targetDifficulty * 3)));
      const divisor = random(2, maxDivisor);
      const quotient = random(1, Math.max(8, Math.min(15, Math.floor(10 + targetDifficulty * 3))));

      const answer = divisor * quotient;  // Ensure clean division

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (divisor > 6) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${variable}/${divisor} = ${quotient}`,
        answer,
        difficulty,
        discrimination: 1.4,
        estimatedTime: 20
      };
    }
  },

  // =========================================================================
  // TWO-STEP EQUATIONS
  // =========================================================================

  'two-step-equation': {
    skillId: 'two-step-equations',
    baseDifficulty: 1.0,
    baseDiscrimination: 1.5,

    generate: (targetDifficulty = 1.0) => {
      // Scale complexity with target difficulty
      const useNegatives = targetDifficulty > 1.3;
      const variable = randomChoice(['x', 'y', 'n']);

      // Scale coefficient ranges based on difficulty
      const maxCoeff = Math.max(2, Math.min(8, Math.floor(4 + targetDifficulty * 2)));
      let coeff = random(2, maxCoeff);
      let constant = useNegatives ? random(-12, 12) : random(-10, 10);
      let answer = random(1, Math.max(6, Math.min(10, Math.floor(8 + targetDifficulty))));

      if (useNegatives && Math.random() < 0.3) {
        coeff = -coeff;
      }

      const result = coeff * answer + constant;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (coeff < 0) difficulty += 0.15;
      if (constant < 0) difficulty += 0.1;
      if (Math.abs(coeff) > 5) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      // Format: 3x + 5 = 14 or 3x - 5 = 4
      const sign = constant >= 0 ? '+' : '';
      const content = `${coeff}${variable} ${sign} ${constant} = ${result}`;

      return {
        content,
        answer,
        difficulty,
        discrimination: 1.5,
        estimatedTime: 30
      };
    }
  },

  // =========================================================================
  // COMBINING LIKE TERMS
  // =========================================================================

  'combining-like-terms': {
    skillId: 'combining-like-terms',
    baseDifficulty: 0.7,
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = 0.7) => {
      const variable = randomChoice(['x', 'y', 'n']);
      const useThreeTerms = targetDifficulty > 1.0;

      // Scale coefficient ranges based on difficulty
      const maxCoeff = Math.max(3, Math.min(8, Math.floor(5 + targetDifficulty * 2)));
      const coeff1 = random(1, maxCoeff);
      const coeff2 = random(1, maxCoeff);
      const coeff3 = useThreeTerms ? random(-5, 5) : 0;

      const answer = coeff1 + coeff2 + coeff3;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (useThreeTerms) difficulty += 0.15;
      if (coeff3 < 0) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      let content;
      if (useThreeTerms) {
        const sign2 = coeff2 >= 0 ? '+' : '';
        const sign3 = coeff3 >= 0 ? '+' : '';
        content = `Simplify: ${coeff1}${variable} ${sign2} ${coeff2}${variable} ${sign3} ${coeff3}${variable}`;
      } else {
        const sign = coeff2 >= 0 ? '+' : '';
        content = `Simplify: ${coeff1}${variable} ${sign} ${coeff2}${variable}`;
      }

      return {
        content,
        answer: `${answer}${variable}`,
        answerType: 'expression',
        difficulty,
        discrimination: 1.3,
        estimatedTime: 20
      };
    }
  },

  // =========================================================================
  // ORDER OF OPERATIONS
  // =========================================================================

  'order-of-operations': {
    skillId: 'order-of-operations',
    baseDifficulty: 0.8,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 0.8) => {
      const useParentheses = targetDifficulty > 1.0;

      // Scale number ranges based on difficulty
      const maxNum = Math.max(5, Math.min(15, Math.floor(8 + targetDifficulty * 4)));

      if (useParentheses) {
        // (a + b) × c
        const a = random(2, maxNum);
        const b = random(2, maxNum);
        const c = random(2, Math.min(6, Math.floor(4 + targetDifficulty)));
        const answer = (a + b) * c;

        // Calculate difficulty, centered on target
        let difficulty = targetDifficulty + 0.15;
        difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

        return {
          content: `(${a} + ${b}) × ${c}`,
          answer,
          difficulty,
          discrimination: 1.4,
          estimatedTime: 25
        };
      } else {
        // a + b × c
        const a = random(2, maxNum);
        const b = random(2, Math.min(8, Math.floor(6 + targetDifficulty)));
        const c = random(2, Math.min(8, Math.floor(6 + targetDifficulty)));
        const answer = a + (b * c);

        return {
          content: `${a} + ${b} × ${c}`,
          answer,
          difficulty: targetDifficulty,
          discrimination: 1.4,
          estimatedTime: 20
        };
      }
    }
  },

  // =========================================================================
  // DISTRIBUTIVE PROPERTY
  // =========================================================================

  'distributive-property': {
    skillId: 'distributive-property',
    baseDifficulty: 1.2,
    baseDiscrimination: 1.5,

    generate: (targetDifficulty = 1.2) => {
      const variable = randomChoice(['x', 'y', 'n']);

      // Scale coefficient ranges based on difficulty
      const maxCoeff = Math.max(2, Math.min(6, Math.floor(3 + targetDifficulty)));
      const coeff = random(2, maxCoeff);
      const term1 = random(1, Math.max(5, Math.min(10, Math.floor(6 + targetDifficulty * 2))));
      const term2 = random(1, Math.max(5, Math.min(10, Math.floor(6 + targetDifficulty * 2))));

      const result1 = coeff * term1;
      const result2 = coeff * term2;

      const sign = Math.random() < 0.5 ? '+' : '-';
      const term2Display = sign === '+' ? term2 : -term2;

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (sign === '-') difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `Expand: ${coeff}(${term1}${variable} ${sign} ${term2})`,
        answer: `${result1}${variable} ${sign} ${result2}`,
        answerType: 'expression',
        difficulty,
        discrimination: 1.5,
        estimatedTime: 30
      };
    }
  },

  // =========================================================================
  // MULTI-STEP EQUATIONS
  // =========================================================================

  'multi-step-equation': {
    skillId: 'solving-multi-step-equations',
    baseDifficulty: 1.5,
    baseDiscrimination: 1.6,

    generate: (targetDifficulty = 1.5) => {
      const variable = randomChoice(['x', 'y']);

      // Scale coefficient ranges based on difficulty
      // 2(x + 3) = 14  →  x = 4
      const maxCoeff = Math.max(2, Math.min(5, Math.floor(3 + targetDifficulty * 0.5)));
      const coeff = random(2, maxCoeff);
      const inner = random(2, Math.max(5, Math.min(8, Math.floor(4 + targetDifficulty))));
      const answer = random(1, Math.max(6, Math.min(10, Math.floor(8 + targetDifficulty * 0.5))));
      const result = coeff * (answer + inner);

      // Calculate difficulty based on features, centered on target
      let difficulty = targetDifficulty;
      if (coeff > 3) difficulty += 0.1;

      // Clamp to reasonable range around target
      difficulty = Math.max(targetDifficulty - 0.3, Math.min(targetDifficulty + 0.3, difficulty));

      return {
        content: `${coeff}(${variable} + ${inner}) = ${result}`,
        answer,
        difficulty,
        discrimination: 1.6,
        estimatedTime: 45
      };
    }
  },

  // =========================================================================
  // ELEMENTARY SKILLS
  // =========================================================================

  'addition-within-10': {
    skillId: 'addition-within-10',
    baseDifficulty: -1.5,  // Very easy (elementary)
    baseDiscrimination: 1.0,

    generate: (targetDifficulty = -1.5) => {
      // For young students, keep numbers small (0-10)
      const a = random(0, 10);
      const b = random(0, 10 - a);  // Ensure sum stays within 10
      const answer = a + b;

      // Difficulty barely varies for this skill
      const difficulty = targetDifficulty;

      return {
        content: `${a} + ${b}`,
        answer,
        difficulty,
        discrimination: 1.0,
        estimatedTime: 5
      };
    }
  },

  'probability-basics': {
    skillId: 'probability-basics',
    baseDifficulty: 0.5,  // Medium difficulty
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = 0.5) => {
      const scenarios = [
        {
          question: 'A bag contains 3 red marbles and 2 blue marbles. What is the probability of picking a red marble?',
          numerator: 3,
          denominator: 5
        },
        {
          question: 'A fair coin is flipped. What is the probability of getting heads?',
          numerator: 1,
          denominator: 2
        },
        {
          question: 'A standard die is rolled. What is the probability of rolling an even number?',
          numerator: 3,
          denominator: 6
        },
        {
          question: 'A bag contains 4 green balls and 6 yellow balls. What is the probability of picking a green ball?',
          numerator: 4,
          denominator: 10
        }
      ];

      const scenario = randomChoice(scenarios);
      const answer = (scenario.numerator / scenario.denominator).toFixed(2);

      return {
        content: scenario.question,
        answer: parseFloat(answer),
        difficulty: targetDifficulty,
        discrimination: 1.3,
        estimatedTime: 15
      };
    }
  },

  // =========================================================================
  // ALGEBRA 2 / HIGH SCHOOL LEVEL
  // These match skillIds that may exist in the database
  // =========================================================================

  'algebra': {
    skillId: 'algebra',
    baseDifficulty: 1.0,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 1.0) => {
      // Solve linear equations
      const a = random(2, 8);
      const b = random(-10, 10);
      const answer = random(-5, 5);
      const result = a * answer + b;

      return {
        content: `Solve for x: ${a}x ${b >= 0 ? '+' : '-'} ${Math.abs(b)} = ${result}`,
        answer,
        difficulty: targetDifficulty,
        discrimination: 1.4,
        estimatedTime: 30
      };
    }
  },

  'circles-circumference-area': {
    skillId: 'circles-circumference-area',
    baseDifficulty: 1.4,
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = 1.4) => {
      const radius = random(2, 10);
      const askCircumference = Math.random() < 0.5;

      if (askCircumference) {
        const answer = Math.round(2 * Math.PI * radius * 100) / 100;
        return {
          content: `Find the circumference of a circle with radius ${radius}. (Use π ≈ 3.14, round to 2 decimal places)`,
          answer,
          difficulty: targetDifficulty,
          discrimination: 1.3,
          estimatedTime: 30
        };
      } else {
        const answer = Math.round(Math.PI * radius * radius * 100) / 100;
        return {
          content: `Find the area of a circle with radius ${radius}. (Use π ≈ 3.14, round to 2 decimal places)`,
          answer,
          difficulty: targetDifficulty,
          discrimination: 1.3,
          estimatedTime: 30
        };
      }
    }
  },

  'circles': {
    skillId: 'circles',
    baseDifficulty: 2.5,
    baseDiscrimination: 1.5,

    generate: (targetDifficulty = 2.5) => {
      // Advanced circle problems - equation of a circle
      const h = random(-5, 5);
      const k = random(-5, 5);
      const r = random(2, 6);

      return {
        content: `Find the center and radius of the circle: (x ${h >= 0 ? '-' : '+'} ${Math.abs(h)})² + (y ${k >= 0 ? '-' : '+'} ${Math.abs(k)})² = ${r * r}`,
        answer: `(${h}, ${k}), r = ${r}`,
        answerType: 'expression',
        difficulty: targetDifficulty,
        discrimination: 1.5,
        estimatedTime: 45
      };
    }
  },

  'area-triangles': {
    skillId: 'area-triangles',
    baseDifficulty: 0.7,
    baseDiscrimination: 1.2,

    generate: (targetDifficulty = 0.7) => {
      const base = random(3, 15);
      const height = random(3, 12);
      const answer = (base * height) / 2;

      return {
        content: `Find the area of a triangle with base ${base} and height ${height}.`,
        answer,
        difficulty: targetDifficulty,
        discrimination: 1.2,
        estimatedTime: 20
      };
    }
  },

  // High-difficulty algebra skills
  'quadratic-equations': {
    skillId: 'quadratic-equations',
    baseDifficulty: 1.8,
    baseDiscrimination: 1.6,

    generate: (targetDifficulty = 1.8) => {
      // Generate factorable quadratics
      const root1 = random(-6, 6);
      const root2 = random(-6, 6);

      // (x - root1)(x - root2) = x² - (root1+root2)x + root1*root2
      const b = -(root1 + root2);
      const c = root1 * root2;

      let content = 'x²';
      if (b !== 0) content += b > 0 ? ` + ${b}x` : ` - ${Math.abs(b)}x`;
      if (c !== 0) content += c > 0 ? ` + ${c}` : ` - ${Math.abs(c)}`;
      content += ' = 0';

      return {
        content: `Solve: ${content}`,
        answer: Math.min(root1, root2),
        difficulty: targetDifficulty,
        discrimination: 1.6,
        estimatedTime: 60
      };
    }
  },

  'systems-equations': {
    skillId: 'systems-equations',
    baseDifficulty: 1.5,
    baseDiscrimination: 1.5,

    generate: (targetDifficulty = 1.5) => {
      // Simple system of 2 equations
      const x = random(-5, 5);
      const y = random(-5, 5);

      // Generate coefficients
      const a1 = random(1, 3);
      const b1 = random(1, 3);
      const a2 = random(1, 3);
      const b2 = random(-3, 3);

      const c1 = a1 * x + b1 * y;
      const c2 = a2 * x + b2 * y;

      return {
        content: `Solve the system:\n${a1}x + ${b1}y = ${c1}\n${a2}x + ${b2}y = ${c2}\n(Enter the value of x)`,
        answer: x,
        difficulty: targetDifficulty,
        discrimination: 1.5,
        estimatedTime: 90
      };
    }
  },

  'polynomials-operations': {
    skillId: 'polynomials-operations',
    baseDifficulty: 1.6,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 1.6) => {
      // Multiply binomials (FOIL)
      const a = random(1, 4);
      const b = random(-5, 5);
      const c = random(1, 4);
      const d = random(-5, 5);

      // (ax + b)(cx + d) = acx² + (ad + bc)x + bd
      const coeff_x2 = a * c;
      const coeff_x = a * d + b * c;
      const constant = b * d;

      const formatBinomial = (coeff, const_term) => {
        let term = coeff === 1 ? 'x' : `${coeff}x`;
        if (const_term > 0) return `(${term} + ${const_term})`;
        if (const_term < 0) return `(${term} - ${Math.abs(const_term)})`;
        return `(${term})`;
      };

      return {
        content: `Expand: ${formatBinomial(a, b)} × ${formatBinomial(c, d)}`,
        answer: `${coeff_x2}x² ${coeff_x >= 0 ? '+' : '-'} ${Math.abs(coeff_x)}x ${constant >= 0 ? '+' : '-'} ${Math.abs(constant)}`,
        answerType: 'expression',
        difficulty: targetDifficulty,
        discrimination: 1.4,
        estimatedTime: 45
      };
    }
  },

  'slope': {
    skillId: 'slope',
    baseDifficulty: 1.0,
    baseDiscrimination: 1.4,

    generate: (targetDifficulty = 1.0) => {
      // Generate slope problems at varying difficulties
      // Higher difficulty = larger numbers or negative coordinates
      const useLargeNumbers = targetDifficulty > 1.0;
      const useNegatives = targetDifficulty > 0.5;

      const maxCoord = useLargeNumbers ? 12 : 6;
      let x1 = random(useNegatives ? -maxCoord : 0, maxCoord);
      let y1 = random(useNegatives ? -maxCoord : 0, maxCoord);
      let x2 = random(useNegatives ? -maxCoord : 0, maxCoord);
      let y2 = random(useNegatives ? -maxCoord : 0, maxCoord);

      // Ensure x1 != x2 (avoid undefined slope)
      while (x1 === x2) {
        x2 = random(useNegatives ? -maxCoord : 0, maxCoord);
      }

      // Calculate slope = (y2 - y1) / (x2 - x1)
      const rise = y2 - y1;
      const run = x2 - x1;
      const gcd = (a, b) => b === 0 ? Math.abs(a) : gcd(b, a % b);
      const divisor = gcd(rise, run);
      const simplifiedRise = rise / divisor;
      const simplifiedRun = run / divisor;

      // Format answer as simplified fraction or integer
      let answer;
      if (simplifiedRun === 1) {
        answer = simplifiedRise;
      } else if (simplifiedRun === -1) {
        answer = -simplifiedRise;
      } else {
        // Keep as fraction string for expression type
        answer = simplifiedRun < 0
          ? `${-simplifiedRise}/${-simplifiedRun}`
          : `${simplifiedRise}/${simplifiedRun}`;
      }

      return {
        content: `Find the slope between (${x1}, ${y1}) and (${x2}, ${y2})`,
        answer,
        difficulty: targetDifficulty,
        discrimination: 1.4,
        estimatedTime: 30
      };
    }
  },

  'permutations': {
    skillId: 'permutations',
    baseDifficulty: 1.8,
    baseDiscrimination: 1.5,

    generate: (targetDifficulty = 1.8) => {
      // Permutation problems: nPr = n!/(n-r)!
      const n = random(5, 10);
      const r = random(2, Math.min(4, n - 1));

      // Calculate nPr = n!/(n-r)!
      const factorial = (num) => {
        let result = 1;
        for (let i = 2; i <= num; i++) result *= i;
        return result;
      };
      const answer = factorial(n) / factorial(n - r);

      const contexts = [
        `How many ways can ${r} students be selected from ${n} students for first, second, and third place?`,
        `In how many ways can ${r} letters be arranged from ${n} different letters?`,
        `How many different ${r}-digit codes can be made from digits 1-${n} if no digit repeats?`
      ];

      return {
        content: randomChoice(contexts),
        answer,
        difficulty: targetDifficulty,
        discrimination: 1.5,
        estimatedTime: 45
      };
    }
  },

  'add-fractions': {
    skillId: 'add-fractions',
    baseDifficulty: 0.0,
    baseDiscrimination: 1.3,

    generate: (targetDifficulty = 0.0) => {
      // Scale difficulty by using different denominators
      const useDifferentDenoms = targetDifficulty > 0.3;

      let denom1, denom2, numer1, numer2;
      if (useDifferentDenoms) {
        // Different denominators - need to find common denominator
        denom1 = randomChoice([2, 3, 4, 5, 6]);
        denom2 = randomChoice([2, 3, 4, 5, 6].filter(d => d !== denom1));
        numer1 = random(1, denom1 - 1);
        numer2 = random(1, denom2 - 1);
      } else {
        // Same denominator - easier
        const denom = randomChoice([4, 6, 8, 10]);
        denom1 = denom;
        denom2 = denom;
        numer1 = random(1, denom - 2);
        numer2 = random(1, denom - numer1);
      }

      // Calculate answer
      const lcd = (denom1 * denom2) / gcd(denom1, denom2);
      const sumNumer = (numer1 * (lcd / denom1)) + (numer2 * (lcd / denom2));
      const g = gcd(sumNumer, lcd);
      const answerNumer = sumNumer / g;
      const answerDenom = lcd / g;

      function gcd(a, b) { return b === 0 ? a : gcd(b, a % b); }

      return {
        content: `Add: ${numer1}/${denom1} + ${numer2}/${denom2}`,
        answer: answerDenom === 1 ? `${answerNumer}` : `${answerNumer}/${answerDenom}`,
        answerType: 'fraction',
        difficulty: targetDifficulty,
        discrimination: 1.3,
        estimatedTime: 30
      };
    }
  }
};

// ===========================================================================
// ADAPTIVE DIFFICULTY ADJUSTMENT
// ===========================================================================

/**
 * Adjust problem difficulty based on student's fluency performance
 *
 * DIRECTIVE 2: Connect fluency to difficulty
 * - If fluencyZScore < -1.0 (Fast/Bored): Increase difficulty
 * - If fluencyZScore > 1.0 (Slow/Struggling): Decrease difficulty
 *
 * @param {Number} baseDifficulty - Base difficulty level
 * @param {Number} fluencyZScore - Student's fluency z-score
 * @returns {Number} Adjusted difficulty
 */
function adjustDifficultyForFluency(baseDifficulty, fluencyZScore) {
  if (!fluencyZScore || isNaN(fluencyZScore)) {
    return baseDifficulty;
  }

  let adjustment = 0;

  if (fluencyZScore < -1.0) {
    // Student is FAST (bored) - increase difficulty
    adjustment = 0.5;
    console.log(`🔥 [Adaptive] Student is fast (z=${fluencyZScore.toFixed(2)}), increasing difficulty by +${adjustment}`);

  } else if (fluencyZScore > 1.0) {
    // Student is SLOW (struggling) - decrease difficulty
    adjustment = -0.5;
    console.log(`🐢 [Adaptive] Student is struggling (z=${fluencyZScore.toFixed(2)}), decreasing difficulty by ${adjustment}`);
  }

  const adjustedDifficulty = baseDifficulty + adjustment;

  // Clamp to reasonable bounds (-2.0 to 3.0)
  return Math.max(-2.0, Math.min(3.0, adjustedDifficulty));
}

/**
 * Determine DOK level based on fluency performance
 *
 * @param {Number} fluencyZScore - Student's fluency z-score
 * @returns {Number} DOK level (1-3)
 */
function determineDOKLevel(fluencyZScore) {
  if (!fluencyZScore || isNaN(fluencyZScore)) {
    return 1; // Default to DOK 1 (Recall)
  }

  if (fluencyZScore < -1.0) {
    // Fast/Bored: Force DOK 3 (Reasoning/Word Problems)
    console.log(`📊 [Adaptive] Forcing DOK 3 (Reasoning) for fast student (z=${fluencyZScore.toFixed(2)})`);
    return 3;

  } else if (fluencyZScore > 1.0) {
    // Slow/Struggling: Force DOK 1 (Recall/Definitions)
    console.log(`📊 [Adaptive] Forcing DOK 1 (Recall) for struggling student (z=${fluencyZScore.toFixed(2)})`);
    return 1;

  } else {
    // Normal range: DOK 2 (Skills/Concepts)
    return 2;
  }
}

// ===========================================================================
// GENERATOR FUNCTIONS
// ===========================================================================

/**
 * Generate a problem at target difficulty for a skill
 *
 * @param {String} skillId - Skill identifier
 * @param {Object} options - { difficulty, templateHint, fluencyModifier }
 * @returns {Object} Generated problem
 */
const { canonicalProblemId, contentHash, wasRecentlyShown } = require('./problemTracking');

const MAX_DEDUP_RETRIES = 5;

/**
 * Build a single problem candidate (no dedup). Internal helper.
 */
function buildProblemCandidate(skillId, options) {
  const { difficulty = 0, templateHint, fluencyModifier } = options;

  let adjustedDifficulty = difficulty;
  let dokLevel = 1;

  if (fluencyModifier && fluencyModifier.fluencyZScore !== undefined) {
    adjustedDifficulty = adjustDifficultyForFluency(difficulty, fluencyModifier.fluencyZScore);
    dokLevel = determineDOKLevel(fluencyModifier.fluencyZScore);
  }

  const matchingTemplates = Object.entries(TEMPLATES)
    .filter(([, template]) => template.skillId === skillId);

  if (matchingTemplates.length === 0) {
    throw new Error(`No templates found for skill: ${skillId}`);
  }

  let templateKey;
  let template;
  if (templateHint && TEMPLATES[templateHint]) {
    templateKey = templateHint;
    template = TEMPLATES[templateHint];
  } else {
    const chosen = randomChoice(matchingTemplates);
    templateKey = chosen[0];
    template = chosen[1];
  }

  const problem = template.generate(adjustedDifficulty);

  const pid = canonicalProblemId({ skillId, content: problem.content, answer: problem.answer });

  return {
    problemId: pid,
    skillId,
    content: problem.content,
    answer: problem.answer,
    answerType: problem.answerType || 'integer',
    irtParameters: {
      difficulty: problem.difficulty,
      discrimination: problem.discrimination,
      calibrationConfidence: 'expert'
    },
    dokLevel,
    metadata: {
      estimatedTime: problem.estimatedTime,
      source: 'template',
      templateId: templateKey,
      contentHash: contentHash(problem.content),
      generationParams: {
        difficulty,
        adjustedDifficulty,
        templateHint,
        fluencyModifier: fluencyModifier || null
      }
    },
    isActive: true
  };
}

/**
 * Generate a problem for a skill. When `user` is supplied, retries up to
 * MAX_DEDUP_RETRIES times to avoid re-showing a problem the user has seen
 * in the last 7 days (see utils/problemTracking.js). After exhausting
 * retries, returns the last candidate — a repeat is better than a crash.
 *
 * @param {string} skillId
 * @param {Object} [options]
 * @param {number} [options.difficulty=0]
 * @param {string} [options.templateHint]
 * @param {Object} [options.fluencyModifier]
 * @param {Object} [user] - Mongoose user doc for dedup. Optional; without
 *   it, dedup is skipped and a single candidate is returned (legacy callers
 *   that don't have a user remain unaffected).
 */
function generateProblem(skillId, options = {}, user = null) {
  if (!user) {
    return buildProblemCandidate(skillId, options);
  }

  let candidate;
  for (let i = 0; i < MAX_DEDUP_RETRIES; i++) {
    candidate = buildProblemCandidate(skillId, options);
    const seen = wasRecentlyShown(user, {
      problemId: candidate.problemId,
      contentHash: candidate.metadata.contentHash,
    });
    if (!seen) return candidate;
  }
  // Fall through — better a repeat than no problem
  return candidate;
}

/**
 * Generate a batch of problems for a skill
 *
 * @param {String} skillId - Skill identifier
 * @param {Number} count - Number of problems to generate
 * @returns {Array} Array of generated problems
 */
function generateBatch(skillId, count = 10) {
  const problems = [];
  const difficultyRange = [-1, -0.5, 0, 0.5, 1.0, 1.5, 2.0];

  for (let i = 0; i < count; i++) {
    const difficulty = randomChoice(difficultyRange);
    problems.push(generateProblem(skillId, { difficulty }));
  }

  return problems;
}

/**
 * A generated problem in the shape models/problem.js stores.
 *
 * The generator speaks its own dialect — `content`, a bare `answer`, an IRT
 * difficulty — and the Problem schema requires `prompt`, `answer.value` and a
 * 1-5 `difficulty`. Handing the raw candidate to `new Problem()` fails
 * validation on all three, which is how the placement test served a question
 * reading "undefined" that could not be answered (site audit, 2026-12-06).
 */
function toProblemDoc(generated) {
  const g = generated || {};
  const theta = Number(g.irtParameters && g.irtParameters.difficulty);
  const t = Number.isFinite(theta) ? theta : 0;
  const answer = (g.answer && typeof g.answer === 'object' && !Array.isArray(g.answer) && 'value' in g.answer)
    ? g.answer
    : { type: 'auto', value: g.answer, equivalents: [] };
  const { content, ...rest } = g;
  return {
    ...rest,
    prompt: g.prompt || content,
    answer,
    difficulty: Math.max(1, Math.min(5, Math.round(((t + 3) / 6) * 4 + 1))),
  };
}

// ===========================================================================
// EXPORTS
// ===========================================================================

module.exports = {
  generateProblem,
  toProblemDoc,
  generateBatch,
  TEMPLATES,
  adjustDifficultyForFluency,
  determineDOKLevel
};
