export type AppStatus = "fase-1" | "fase-2" | "fase-3" | "fase-4" | "planeada";

export interface CatalogApp {
  id: string;
  name: string;
  visibility: "Pública" | "Personal";
  phase: string;
  status: AppStatus;
  summary: string;
  path?: string;
}

export const APPS: CatalogApp[] = [
  { id: "A01", name: "Hub del Ecosistema", visibility: "Pública", phase: "F1", status: "fase-1", summary: "Catálogo de las 25 apps y estado de la fase actual.", path: "/" },
  { id: "A02", name: "Agent Trace Viewer", visibility: "Pública", phase: "F1", status: "fase-1", summary: "Trazas, latencia y caché de cada llamada que pasa por llm-gateway.", path: "/trazas" },
  { id: "A03", name: "MCP Directory & Playground", visibility: "Pública", phase: "F2", status: "fase-2", summary: "Probar herramientas de servidores MCP.", path: "/mcp" },
  { id: "A04", name: "Prompt & Eval Studio", visibility: "Pública", phase: "F2", status: "fase-2", summary: "Versionado de prompts y comparaciones A/B.", path: "/evals" },
  { id: "A05", name: "RAG Studio", visibility: "Pública", phase: "F1", status: "fase-1", summary: "Indexa texto y busca fragmentos en pgvector.", path: "/rag" },
  { id: "A06", name: "Multi-Agent Debate Arena", visibility: "Pública", phase: "F2", status: "fase-2", summary: "Agentes con roles opuestos debaten una decisión técnica.", path: "/debates" },
  { id: "A07", name: "SQL & RLS Copilot", visibility: "Pública", phase: "F3", status: "fase-3", summary: "Genera migraciones SQL y políticas RLS.", path: "/sql" },
  { id: "A08", name: "Architecture & PR Reviewer", visibility: "Pública", phase: "F2", status: "fase-2", summary: "Revisa un spec, diagrama o diff y devuelve riesgos.", path: "/reviews" },
  { id: "A09", name: "Ecosystem MCP Console", visibility: "Pública", phase: "F2", status: "fase-2", summary: "Servidor MCP que expone el ecosistema como herramientas.", path: "/mcp-ecosystem" },
  { id: "A10", name: "Voice-to-Spec Builder", visibility: "Pública", phase: "F3", status: "fase-3", summary: "Convierte una idea en brief y tickets.", path: "/voice-spec" },
  { id: "A11", name: "Webhook & Rate-Limit Lab", visibility: "Pública", phase: "F3", status: "fase-3", summary: "Captura webhooks y simula rate limits.", path: "/webhooks" },
  { id: "A12", name: "LLM Gateway Dashboard", visibility: "Pública", phase: "F1", status: "fase-1", summary: "Caché, cuota y volumen de llamadas por app.", path: "/gateway" },
  { id: "A13", name: "OpenAPI & JSON Contract Diff", visibility: "Pública", phase: "F4", status: "fase-4", summary: "Detecta breaking changes entre dos esquemas.", path: "/contracts" },
  { id: "A14", name: "Amplify Basic & LLM Calculator", visibility: "Pública", phase: "F4", status: "fase-4", summary: "Calcula cupos de Amplify Basic y presupuesto de tokens.", path: "/calculator" },
  { id: "A15", name: "Peru Tech Events Radar", visibility: "Pública", phase: "F3", status: "fase-3", summary: "Eventos tech en Perú, generados como sitio estático.", path: "/events" },
  { id: "A16", name: "Job Pipeline & Fit Scorer", visibility: "Personal", phase: "F2", status: "fase-2", summary: "Vacantes remotas con score contra tu CV.", path: "/jobs" },
  { id: "A17", name: "CV Tailor Studio", visibility: "Personal", phase: "F2", status: "fase-2", summary: "Adapta el CV a cada vacante sin inventar experiencia.", path: "/cv" },
  { id: "A18", name: "System Design & AI Coach", visibility: "Personal", phase: "F3", status: "fase-3", summary: "Simulacros de entrevistas.", path: "/coach" },
  { id: "A19", name: "Second Brain RAG", visibility: "Personal", phase: "F1", status: "fase-1", summary: "Notas personales buscables en el backend privado.", path: "/brain" },
  { id: "A20", name: "Daily Brief & Reading Queue", visibility: "Personal", phase: "F3", status: "fase-3", summary: "Resume enlaces y los guarda en Second Brain.", path: "/reading" },
  { id: "A21", name: "Product-to-Dev Spec Hub", visibility: "Personal", phase: "F3", status: "fase-3", summary: "Aterriza ideas antes de construirlas.", path: "/product-specs" },
  { id: "A22", name: "Monitor de Presión y Hábitos", visibility: "Personal", phase: "F4", status: "fase-4", summary: "Registro diario de presión, peso y ejercicio.", path: "/health-monitor" },
  { id: "A23", name: "Meal Planner Bajo en Sodio", visibility: "Personal", phase: "F4", status: "fase-4", summary: "Menús semanales conectados al historial de salud.", path: "/meals" },
  { id: "A24", name: "Finanzas y Suscripciones", visibility: "Personal", phase: "F4", status: "fase-4", summary: "Suscripciones y gastos en PEN/USD.", path: "/finances" },
  { id: "A25", name: "Sandbox de Experimentos", visibility: "Personal", phase: "F4", status: "fase-4", summary: "Prototipos de agentes antes de publicarlos.", path: "/sandbox" },
];
