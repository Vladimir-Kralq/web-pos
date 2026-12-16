import { ErpRejection, Failure } from "./erp";
// Never forward upstream tracebacks or HTML into the operator interface. A native
// ERPNext rejection keeps only its exception class and sanitized validation text.
export function publicError(error: unknown): { status: number; error: string; erp?: { exception: string; detail: string } } {
    const status = error instanceof Failure ? error.status : 503;
    if (error instanceof ErpRejection) {
        console.warn("POS request rejected by ERPNext", { status, exception: error.exception });
        const native = "ERPNext " + error.exception + ": " + error.detail;
        return { status, error: error.context ? error.context + " " + native : native, erp: { exception: error.exception, detail: error.detail } };
    }
    console.warn("POS request failed", { status, kind: error instanceof Failure ? "service" : "unexpected" });
    const messages: Record<number, string> = {
        400: "Проверете въведените данни и потвърдете действието.",
        401: "Сесията изтече. Влезте отново.",
        403: "Нямате необходимите права за това действие.",
        404: "Записът не е намерен или вече не е достъпен.",
        409: "Състоянието е променено или действието вече се обработва. Обновете данните преди нов опит.",
        413: "Данните са твърде големи. Намалете броя записи и опитайте отново.",
        422: "Записът не е приет. Проверете сумите и задължителните полета.",
        429: "Твърде много опити. Изчакайте и опитайте отново.",
        503: "Услугата временно е недостъпна. Проверете връзката или се свържете с отговорника на обекта.",
    };
    // Application-written messages that tell the operator what has to happen next.
    const shown = ["Невалидно потребителско име или парола.", "Настройките на сървъра изискват корекция преди отваряне на смяна.", "Смяната съдържа POS Invoice документи. Приключете я в ERPNext."];
    return { status, error: error instanceof Failure && shown.includes(error.message) ? error.message : messages[status] ?? messages[503] };
}
