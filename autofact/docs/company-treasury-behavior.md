# Caja y bancos del portal empresarial

## Comportamiento funcional

- Cada empresa tiene una sola cuenta de efectivo predeterminada. Si todavía no existe, AutoFact crea una vez **Caja principal**.
- Registrar un gasto, pago o cobro **no crea una caja ni una cuenta nueva**. La operación se asocia a una cuenta activa ya configurada.
- Efectivo usa la caja seleccionada o, si no se indica, la caja predeterminada.
- Transferencia, tarjeta y cheque requieren una cuenta bancaria activa. Se usa la seleccionada o la bancaria predeterminada; si no existe, la operación se rechaza con una indicación para configurarla.
- Crédito/a plazo no crea movimiento de tesorería inmediato; crea o actualiza la cuenta por pagar.
- Las cajas y cuentas adicionales solo se crean explícitamente desde **Caja y bancos → Configuración de fondos**.

## Saldos y trazabilidad

- El saldo inicial solo se acepta al crear una cuenta y se registra como un movimiento de apertura inmutable e idempotente.
- Editar una cuenta no reescribe saldos ni movimientos anteriores.
- Una cuenta predeterminada no puede desactivarse hasta elegir otra del mismo tipo como predeterminada.
- Una cuenta con movimientos no puede cambiar de tipo.
- Cada alta, edición, movimiento de apertura, pago, cobro y gasto queda aislado por empresa y se registra en auditoría y en la cola de sincronización.
- Los movimientos históricos sin cuenta continúan visibles como **Histórico sin asignar**; no se inventa una asociación.

## Datos bancarios

- El portal guarda nombre descriptivo, institución y un identificador opcional enmascarado como `****1234`.
- No se aceptan números de cuenta completos, claves, tokens ni credenciales bancarias.
- La vista previa local usa exclusivamente datos ficticios marcados como demostración.

## Estado de la integración

- AutoFact continúa como fuente de verdad.
- El portal no modifica integración SRI, firma electrónica ni motor de emisión/autorización.
- No se realizó despliegue de esta funcionalidad.
