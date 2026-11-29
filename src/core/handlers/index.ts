import { JobTypeRegistry } from '../job-registry.js';
import { codeAnalysisHandler } from './code-analysis.handler.js';
import { dataProcessingHandler } from './data-processing.handler.js';
import { fibonacciHandler } from './fibonacci.handler.js';

export { codeAnalysisHandler } from './code-analysis.handler.js';
export { dataProcessingHandler } from './data-processing.handler.js';
export { fibonacciHandler } from './fibonacci.handler.js';

export function createDefaultJobRegistry(): JobTypeRegistry {
  return new JobTypeRegistry()
    .register(codeAnalysisHandler)
    .register(dataProcessingHandler)
    .register(fibonacciHandler);
}
