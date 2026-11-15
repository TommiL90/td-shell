# RDD en Gentle Shell: cómo funcionaba en el fork y qué rescató Tomidev Shell

Este documento describe **RDD (Receipt-Driven Development)** tal como existía en Gentle Shell en el commit desde el que se hizo el fork de Tomidev Shell, los problemas que tenía y qué partes se conservaron.

**Fuentes y alcance.** Todo lo afirmado aquí se leyó en el commit base del fork (`d17c6f98c`, justo después de `v4.7.0`): el contrato de review (`contracts/review-provider-contract-mirror/v1.4.0/bundle/orchestration/pi.md`), `docs/review-integration.md`, `docs/review-coordinator.md`, el triage `docs/rdd-odd-friction-triage-2026-11-07.md` y `lib/review-*.ts`. El binario Go `gentle-ai` no está en este repositorio, así que su implementación interna no se pudo leer; lo que depende de él está marcado en la sección 7.

---

## 1. Qué era RDD

RDD era una revisión multi-modelo de un cambio ya implementado, ejecutada sobre una copia congelada del diff y coordinada por una autoridad externa (el binario Go `gentle-ai`). El paquete de Pi era solo transporte: reenviaba tokens opacos emitidos por Go y no decidía nada.

En el commit del fork, RDD **no era un requisito para comitear** y **no corría en cada cambio**. El contrato lo define como "an extra outside view for high-risk work, never a per-candidate ritual".

## 2. Flujo en el commit del fork

```mermaid
flowchart TD
    A["Implementación terminada y verificada"] --> B["assess: nivel de riesgo determinista"]
    B -->|"riesgo no alto y sin pedido"| Z["Sin review; sigue la política normal"]
    B -->|"riesgo alto o pedido explícito"| C["inspect + START con lentes elegidas y una razón"]
    C --> D{"¿El humano consiente este candidato?"}
    D -->|No| Z
    D -->|Sí| E["Go congela el candidato en .git/gentle-ai/candidate-views"]
    E --> F["1 a 4 lentes revisan el árbol inmutable"]
    F --> G{"¿Hallazgos severos causados por el candidato?"}
    G -->|No| K["Acknowledge: cierra el review"]
    G -->|Sí| H["Un lote al refutador"]
    H --> I["Como máximo una corrección acotada"]
    I --> J["Validador dirigido revisa solo esa corrección"]
    J --> K
    K --> Z
```

1. **Disparo.** Con la implementación terminada y antes de reportarla, el orquestador llamaba a `assess`. Solo iniciaba un review si el resultado era riesgo alto (`reviewDue`) o si el usuario lo pedía.
2. **Lentes.** El orquestador elegía las lentes pertinentes por consecuencia y daba una sola razón (`lensesReason`). "A change that touches one concern pays for one lens."
3. **Consentimiento.** El interruptor global de RDD (activado por defecto) permitía el review, pero cada candidato de riesgo medio o alto requería consentimiento explícito del usuario. Antes de la primera captura se mostraba un pronóstico de las corridas.
4. **Congelado.** Go materializaba el candidato en `.git/gentle-ai/candidate-views/` y ligaba el review a su hash; los revisores solo veían ese árbol.
5. **Revisión.** Cada lente era una completion pura: un único mensaje con el prompt materializado por Go, sin herramientas, sin sesión y sin proceso hijo. El modelo de cada lente lo elegía el usuario; sin modelo configurado, la lente se rechazaba en vez de heredar otro.
6. **Hallazgos.** Cada hallazgo llevaba severidad, clase de evidencia (`deterministic | inferential | insufficient`), causalidad (`introduced | behavior-activated | worsened | pre-existing | base-only | unknown`) y referencias de prueba. Solo los severos causados por el candidato bloqueaban; los preexistentes pasaban a seguimiento.
7. **Refutación.** Los hallazgos severos iban en un lote a un refutador de solo lectura, que respondía `corroborated | refuted | inconclusive`.
8. **Corrección.** Como máximo una corrección acotada, con presupuesto de min(200, mitad de las líneas del diff). Un validador dirigido comprobaba solo esa corrección.
9. **Cierre.** El acknowledge cerraba el review. "A review outcome is informational and never authorizes delivery": commit, push y PR seguían siendo decisiones del usuario.

## 3. Componentes

| Componente | Qué hacía |
| --- | --- |
| Binario Go `gentle-ai` | Dueño del worktree, el linaje, el congelado, la selección, la corrección, el validador y la aprobación. Emitía tokens opacos que el host ejecutaba sin interpretarlos. |
| Vistas de candidato | Copia inmutable del cambio en `.git/gentle-ai/candidate-views/`, ligada al review por hashes sha256. |
| Lentes | `review-risk`, `review-resilience`, `review-readability`, `review-reliability`: de una a cuatro por review. |
| Refutador y validador | `review-refuter` y `review-validator`: roles sin archivo de agente, enrutados por clave. |
| Fachada de herramientas | `gentle_review`, `gentle_review_capture`, `gentle_review_capture_group`: unas nueve declaraciones de herramientas (17.275 bytes). |
| Contrato en el prompt | El texto de orquestación se inyectaba en el prompt de la sesión principal (unos 11,5 KB). |

En el paquete, la integración sumaba cerca de 18.000 líneas en `lib/review-*.ts` y `lib/native-review-cli.ts`, y unos 99 archivos de test.

## 4. Lo que ya había cambiado antes del fork

La idea original de RDD, "ningún cambio llega a Git sin recibo", ya no estaba vigente:

- **Delivery gate retirado.** El commit `7214cec59` ("fix(review): retire delivery command gates", 2026-08-21) eliminó la intercepción de `git commit`/`git push` y `lib/git-commit-transaction.ts`. Desde entonces el paquete declara que no usa la autoridad del review para decidir, autorizar ni bloquear comandos de entrega.
- **Review proporcional.** El review pasó de ritual por candidato a vista externa solo para riesgo alto o a pedido, con lentes elegidas en vez de las cuatro fijas.
- **Después del fork.** Upstream agregó una evaluación del rango comiteado antes de la entrega por shell (PR 3005, 2026-11-07). No se revisó si bloquea la entrega.

## 5. Problemas documentados

El triage del 2026-11-07 agrupa los reportes abiertos. Los de prioridad alta son casi todos del ciclo de vida y del transporte, no de la calidad del review:

- La entrega ocurría antes que el review en pedidos combinados de commit, push o PR.
- Continuidad rota entre corrección, reinicio, selección y acknowledge.
- Hallazgos bloqueantes falsos y rechazo de una restauración legítima.
- Revisores colgados, procesos hijo sin cerrar y desconexiones a mitad de stream.
- Routing de modelo, autenticación o proveedor que impedía todo review.
- Campos generados inválidos o salida truncada que dejaban slots atascados.

Como prioridad media figuran el timeout fijo de 3 segundos al arrancar, el consentimiento repetido en la misma sesión, los fallos al preparar el candidato (repos no Git, multi-repo, longitud de rutas en Windows) y seguir midiendo el costo en turnos, duración y bytes de prompt.

En este fork, el review nativo falló además con `lens_context_budget_exceeded` en una rama grande: una lente sin herramientas recibe todo el contexto en un solo prompt y no puede explorar por su cuenta.

## 6. Qué conserva Tomidev Shell

En Tomidev Shell el review es la skill `requesting-code-review`, con lentes despachadas como subagentes de solo lectura. Corre a pedido o en el checkpoint final (el cierre de un trabajo Full Lean); cuando un cambio de otro carril cierra con `Risk: item N`, el orquestador lo ofrece en una línea y solo corre si el usuario acepta.

**Rescatado de RDD** (reglas de calidad, sin maquinaria):

| Regla | Para qué sirve |
| --- | --- |
| Causa y clase de evidencia en cada hallazgo severo | Solo lo introducido por el cambio cuenta para el veredicto; lo preexistente queda como seguimiento. |
| Refutador independiente (`review-refuter`) | El orquestador dirigió el cambio, así que no rechaza solo un hallazgo severo. |
| Lentes por consecuencia con una razón escrita | Una lente por preocupación tocada, no cuatro por defecto. |
| Una corrección acotada y recheck limitado | Evita los bucles de corrección y los barridos nuevos. |
| Fallo cerrado | Una lente que no pudo revisar se reporta como "not reviewed", nunca como aprobación. |

**No rescatado:**

| Pieza | Motivo |
| --- | --- |
| Autoridad Go, tokens opacos, acknowledge | Protegen contra un orquestador no confiable y dejan rastro para un equipo. En un harness personal cada commit ya pasa por una confirmación humana. |
| Congelado del candidato | Es la base de esa autoridad y la fuente de los fallos de preparación del candidato. |
| Consentimiento por candidato y pronóstico | El review ya es a pedido o por oferta explícita. |
| Revisores sin herramientas | Causa del `lens_context_budget_exceeded`; un revisor con herramientas puede leer llamadores y la base. |
| Clasificador de riesgo por rutas (`lib/review-risk.ts`) | Marca riesgo alto por palabras en la ruta (`update`, `process`, `shell`, `tokens`), que en este repo aparecen casi siempre. El harness clasifica por la línea `Risk`. |
| Cualquier bloqueo de commits | Upstream mismo lo retiró. |

## 7. No verificado

- **Firmas criptográficas.** En el lado TypeScript solo aparecen hashes sha256 que ligan el review al candidato y tokens opacos. Si el binario Go firma los recibos no se pudo comprobar.
- **Prompts de las lentes, el refutador y el validador.** Los materializaba Go; el paquete solo conserva sus esquemas de resultado.
- **Costo real en tokens y latencia.** El triage lo deja como medición pendiente; no hay cifras verificadas.
