/**
 * Política de privacidad de TacamaMesa (Ley N.º 29733 y su Reglamento, D.S. 016-2024-JUS).
 * Es un borrador de trabajo: debe revisarlo el restaurante y su asesor legal antes de operar.
 * Los datos que el restaurante debe completar están marcados en CONTACTO_PRIVACIDAD y RESPONSABLE.
 * El texto en español es el vinculante; inglés, francés, portugués y alemán son traducciones de cortesía.
 */

import type { Idioma } from './i18n';

export const VERSION_TERMINOS = '2026-12';

export const RESPONSABLE = 'El Tambo de Tacama (Viña Tacama S.A.), Ica, Perú';
// Lo define el restaurante (correo para ejercer derechos): se configura con VITE_CONTACTO_PRIVACIDAD, sin tocar el código
const CONTACTO = (import.meta.env?.VITE_CONTACTO_PRIVACIDAD as string | undefined)?.trim();
export const CONTACTO_PRIVACIDAD: Record<Idioma, string> = {
  es: CONTACTO || 'por definir por el restaurante antes de operar',
  en: CONTACTO || 'to be defined by the restaurant before going live',
  fr: CONTACTO || 'à définir par le restaurant avant la mise en service',
  pt: CONTACTO || 'a definir pelo restaurante antes de operar',
  de: CONTACTO || 'wird vom Restaurant vor Betriebsbeginn festgelegt',
};

export interface SeccionLegal { titulo: string; texto: string }

export const POLITICA: Record<Idioma, { titulo: string; actualizada: string; secciones: SeccionLegal[] }> = {
  es: {
    titulo: 'Política de privacidad',
    actualizada: 'Versión ' + VERSION_TERMINOS,
    secciones: [
      { titulo: '1. Quién es el responsable', texto: RESPONSABLE + '. Es el titular del banco de datos «Comandas y atención de comensales» y decide cómo se tratan sus datos. Contacto de privacidad: ' + CONTACTO_PRIVACIDAD.es + '.' },
      { titulo: '2. Qué datos tratamos', texto: 'Los que usted indica: alergias e intolerancias alimentarias (datos de salud, que son datos sensibles), gustos, el nombre o apodo de cada comensal (opcional), si un comensal es niño, el método de pago elegido, y su calificación y comentario. Del pedido guardamos los platos, la hora y la mesa. No pedimos documento de identidad, teléfono ni correo, y no hay cuentas de comensal.' },
      { titulo: '3. Para qué los usamos', texto: 'Para preparar su pedido con seguridad (la cocina ve sus alergias), recomendarle platos y bebidas, preparar el cobro, y mejorar nuestra atención con sus calificaciones y estadísticas agregadas. No los usamos para publicidad ni los vendemos o cedemos a terceros.' },
      { titulo: '4. Consentimiento', texto: 'Tratamos sus datos solo con su consentimiento libre, previo, expreso, informado e inequívoco. Conservar sus datos de salud (alergias) con el pedido es opcional y se autoriza en una casilla aparte; si no la marca, se usan solo para preparar su pedido y se borran al terminar. Si el comensal es menor de edad, la acepta su adulto responsable. Puede retirar su consentimiento en cualquier momento; si no desea declarar alergias, consulte a su mozo antes de pedir.' },
      { titulo: '5. Con quién los compartimos', texto: 'Con el personal de cocina y salón del restaurante, solo en lo necesario para atenderlo. Los proveedores tecnológicos que alojan el sistema tratan los datos por encargo del restaurante, con deber de confidencialidad. No hay otras comunicaciones de datos.' },
      { titulo: '6. Cuánto tiempo los conservamos', texto: 'Sus gustos y alergias se guardan en su dispositivo solo mientras la pestaña esté abierta. El pedido (con las alergias y notas que usted indicó) se conserva hasta 12 meses para atender reclamos y obligaciones del restaurante; luego se elimina o se anonimiza.' },
      { titulo: '7. Sus derechos', texto: 'Puede ejercer sus derechos de información, acceso, rectificación, cancelación y oposición, y los demás que reconoce la Ley N.º 29733 y su Reglamento, escribiendo al contacto de privacidad indicado arriba. Si considera que no atendimos su solicitud, puede acudir a la Autoridad Nacional de Protección de Datos Personales (Ministerio de Justicia y Derechos Humanos).' },
      { titulo: '8. Seguridad y almacenamiento en su dispositivo', texto: 'El personal accede con cuenta propia y según su rol. En su dispositivo, el almacenamiento de sesión del navegador recuerda su perfil mientras la pestaña está abierta; además se guarda una copia de la carta y, si no hay conexión, el pedido pendiente (incluidas las alergias declaradas) hasta que se envía. No usamos cookies publicitarias ni de seguimiento.' },
      { titulo: '9. Cambios', texto: 'Si esta política cambia, le pediremos su aceptación nuevamente en su próxima visita.' },
    ],
  },
  en: {
    titulo: 'Privacy policy',
    actualizada: 'Version ' + VERSION_TERMINOS,
    secciones: [
      { titulo: '1. Who is responsible', texto: RESPONSABLE + '. It owns the "Orders and guest service" database and decides how your data is handled. Privacy contact: ' + CONTACTO_PRIVACIDAD.en + '.' },
      { titulo: '2. What data we process', texto: 'What you tell us: food allergies and intolerances (health data, which is sensitive data), tastes, each guest\'s name or nickname (optional), whether a guest is a child, the payment method you choose, and your rating and comment. From the order we keep the dishes, the time and the table. We do not ask for ID, phone or email, and there are no guest accounts.' },
      { titulo: '3. What we use it for', texto: 'To prepare your order safely (the kitchen sees your allergies), recommend dishes and drinks, prepare payment, and improve our service with ratings and aggregate statistics. We do not use it for advertising and we do not sell or hand it to third parties.' },
      { titulo: '4. Consent', texto: 'We process your data only with your free, prior, express, informed and unequivocal consent. Keeping your health data (allergies) with the order is optional and authorised in a separate box; if you leave it unticked, it is used only to prepare your order and deleted when it ends. For a minor, the responsible adult accepts. You can withdraw consent at any time; if you prefer not to declare allergies, please ask your waiter before ordering.' },
      { titulo: '5. Who we share it with', texto: 'With the restaurant\'s kitchen and floor staff, only as needed to serve you. The technology providers that host the system process the data on the restaurant\'s behalf, under a duty of confidentiality. There are no other disclosures.' },
      { titulo: '6. How long we keep it', texto: 'Your tastes and allergies stay on your device only while the tab is open. The order (with the allergies and notes you gave) is kept for up to 12 months to handle claims and the restaurant\'s obligations; afterwards it is deleted or anonymised.' },
      { titulo: '7. Your rights', texto: 'You can exercise your rights of information, access, rectification, cancellation and objection, and the others recognised by Peruvian Law No. 29733 and its Regulations, by writing to the privacy contact above. If you feel we did not handle your request, you can go to the National Authority for Personal Data Protection (Ministry of Justice and Human Rights).' },
      { titulo: '8. Security and storage on your device', texto: 'Staff sign in with their own account according to their role. On your device, the browser\'s session storage remembers your profile while the tab is open; we also keep a copy of the menu and, when offline, the pending order (including declared allergies) until it is sent. We use no advertising or tracking cookies.' },
      { titulo: '9. Changes', texto: 'If this policy changes, we will ask for your acceptance again on your next visit.' },
    ],
  },
  fr: {
    titulo: 'Politique de confidentialité',
    actualizada: 'Version ' + VERSION_TERMINOS,
    secciones: [
      { titulo: `1. Responsable du traitement`, texto: RESPONSABLE + `. Il est titulaire du fichier « Commandes et service aux clients » et décide du traitement de vos données. Contact confidentialité : ` + CONTACTO_PRIVACIDAD.fr + '.' },
      { titulo: `2. Données traitées`, texto: `Ce que vous indiquez : allergies et intolérances alimentaires (données de santé, sensibles), goûts, prénom ou surnom de chaque convive (facultatif), présence d’un enfant, mode de paiement, note et commentaire. De la commande, nous gardons les plats, l’heure et la table. Nous ne demandons ni pièce d’identité, ni téléphone, ni e-mail, et il n’y a pas de compte client.` },
      { titulo: `3. Finalités`, texto: `Préparer votre commande en sécurité (la cuisine voit vos allergies), recommander des plats et des boissons, préparer le paiement et améliorer le service grâce à vos évaluations et à des statistiques agrégées. Pas de publicité, ni vente ni cession à des tiers.` },
      { titulo: `4. Consentement`, texto: `Nous traitons vos données uniquement avec votre consentement libre, préalable, exprès, éclairé et sans équivoque. La conservation de vos données de santé est facultative et s’autorise dans une case distincte ; sinon elles servent seulement à préparer la commande et sont effacées ensuite. Pour un mineur, l’adulte responsable accepte. Vous pouvez retirer votre consentement à tout moment ; si vous préférez ne pas déclarer d’allergies, consultez votre serveur avant de commander.` },
      { titulo: `5. Destinataires`, texto: `Le personnel de cuisine et de salle, dans la seule mesure nécessaire. Les prestataires qui hébergent le système agissent pour le compte du restaurant, avec obligation de confidentialité. Il n’y a pas d’autres communications de données.` },
      { titulo: `6. Durée de conservation`, texto: `Vos goûts et allergies restent sur votre appareil tant que l’onglet est ouvert. La commande (avec les allergies et les notes indiquées) est conservée jusqu’à 12 mois pour traiter les réclamations et respecter les obligations du restaurant, puis supprimée ou anonymisée.` },
      { titulo: `7. Vos droits`, texto: `Information, accès, rectification, annulation, opposition et autres droits prévus par la loi péruvienne n° 29733, en écrivant au contact ci-dessus. Si vous estimez que votre demande n’a pas été traitée, vous pouvez saisir l’Autorité nationale de protection des données personnelles (ministère de la Justice et des Droits de l’homme).` },
      { titulo: `8. Sécurité et stockage`, texto: `Le personnel se connecte avec son propre compte selon son rôle. Sur votre appareil, nous utilisons le stockage de session du navigateur, une copie de la carte et, hors ligne, la commande en attente (allergies déclarées comprises) jusqu’à son envoi ; aucun cookie publicitaire ni de suivi.` },
      { titulo: `9. Modifications`, texto: `Si cette politique change, nous vous demanderons à nouveau votre accord lors de votre prochaine visite.` },
    ],
  },
  pt: {
    titulo: 'Política de privacidade',
    actualizada: 'Versão ' + VERSION_TERMINOS,
    secciones: [
      { titulo: `1. Responsável`, texto: RESPONSABLE + `. É o titular do banco de dados «Pedidos e atendimento a clientes» e decide como os seus dados são tratados. Contato de privacidade: ` + CONTACTO_PRIVACIDAD.pt + '.' },
      { titulo: `2. Dados tratados`, texto: `O que você informa: alergias e intolerâncias alimentares (dados de saúde, sensíveis), gostos, nome ou apelido de cada cliente (opcional), se há uma criança, forma de pagamento, nota e comentário. Do pedido guardamos pratos, hora e mesa. Não pedimos documento, telefone nem e-mail, e não há contas de cliente.` },
      { titulo: `3. Finalidades`, texto: `Preparar o pedido com segurança (a cozinha vê as alergias), recomendar pratos e bebidas, preparar a cobrança e melhorar o atendimento com as suas avaliações e estatísticas agregadas. Não usamos para publicidade, não vendemos nem cedemos a terceiros.` },
      { titulo: `4. Consentimento`, texto: `Tratamos os dados somente com consentimento livre, prévio, expresso, informado e inequívoco. Conservar os dados de saúde é opcional e autorizado numa caixa separada; se não marcar, são usados só para preparar o pedido e apagados no final. Para menores, aceita o adulto responsável. Você pode retirar o consentimento a qualquer momento; se preferir não declarar alergias, consulte o garçom antes de pedir.` },
      { titulo: `5. Com quem compartilhamos`, texto: `Com a equipe de cozinha e salão, apenas no necessário. Os fornecedores que hospedam o sistema atuam em nome do restaurante, com dever de confidencialidade. Não há outras comunicações de dados.` },
      { titulo: `6. Prazo de conservação`, texto: `Gostos e alergias ficam no seu aparelho somente enquanto a aba estiver aberta. O pedido (com as alergias e observações informadas) é conservado por até 12 meses para atender reclamações e obrigações do restaurante e depois eliminado ou anonimizado.` },
      { titulo: `7. Seus direitos`, texto: `Informação, acesso, retificação, cancelamento, oposição e os demais previstos na Lei peruana n.º 29733, escrevendo ao contato acima. Se considerar que o seu pedido não foi atendido, pode recorrer à Autoridade Nacional de Proteção de Dados Pessoais (Ministério da Justiça e Direitos Humanos).` },
      { titulo: `8. Segurança e armazenamento`, texto: `A equipe entra com conta própria conforme a função. No seu aparelho usamos o armazenamento de sessão do navegador, uma cópia do cardápio e, sem conexão, o pedido pendente (incluindo as alergias declaradas) até o envio; sem cookies publicitários ou de rastreamento.` },
      { titulo: `9. Alterações`, texto: `Se esta política mudar, pediremos novamente a sua aceitação na próxima visita.` },
    ],
  },
  de: {
    titulo: 'Datenschutzerklärung',
    actualizada: 'Version ' + VERSION_TERMINOS,
    secciones: [
      { titulo: `1. Verantwortlicher`, texto: RESPONSABLE + `. Er ist Inhaber der Datensammlung „Bestellungen und Gästebetreuung“ und entscheidet über die Verarbeitung Ihrer Daten. Datenschutzkontakt: ` + CONTACTO_PRIVACIDAD.de + '.' },
      { titulo: `2. Welche Daten`, texto: `Ihre Angaben: Allergien und Unverträglichkeiten (sensible Gesundheitsdaten), Vorlieben, Name oder Spitzname je Gast (optional), ob ein Kind dabei ist, Zahlungsart, Bewertung und Kommentar. Zur Bestellung speichern wir Gerichte, Uhrzeit und Tisch. Wir verlangen weder Ausweis noch Telefon oder E-Mail; es gibt keine Gästekonten.` },
      { titulo: `3. Zwecke`, texto: `Sichere Zubereitung (die Küche sieht Ihre Allergien), Empfehlungen, Vorbereitung der Zahlung und Verbesserung des Service anhand Ihrer Bewertungen und zusammengefasster Statistiken. Keine Werbung, kein Verkauf und keine Weitergabe an Dritte.` },
      { titulo: `4. Einwilligung`, texto: `Wir verarbeiten Daten nur mit Ihrer freien, vorherigen, ausdrücklichen, informierten und eindeutigen Einwilligung. Das Speichern der Gesundheitsdaten ist freiwillig und wird in einem eigenen Feld erlaubt; ohne Häkchen dienen sie nur der Zubereitung und werden danach gelöscht. Bei Minderjährigen stimmt die verantwortliche erwachsene Person zu. Sie können die Einwilligung jederzeit widerrufen; wenn Sie keine Allergien angeben möchten, fragen Sie vor der Bestellung Ihre Servicekraft.` },
      { titulo: `5. Empfänger`, texto: `Küchen- und Servicepersonal, nur soweit nötig. Technische Dienstleister verarbeiten die Daten im Auftrag des Restaurants und sind zur Vertraulichkeit verpflichtet. Darüber hinaus werden keine Daten weitergegeben.` },
      { titulo: `6. Speicherdauer`, texto: `Vorlieben und Allergien bleiben nur auf Ihrem Gerät, solange der Tab offen ist. Die Bestellung (mit den angegebenen Allergien und Hinweisen) wird bis zu 12 Monate für Reklamationen und Pflichten des Restaurants aufbewahrt und dann gelöscht oder anonymisiert.` },
      { titulo: `7. Ihre Rechte`, texto: `Auskunft, Zugang, Berichtigung, Löschung, Widerspruch und weitere Rechte nach dem peruanischen Gesetz Nr. 29733, per Nachricht an den obigen Kontakt. Wenn Sie meinen, dass Ihr Anliegen nicht bearbeitet wurde, können Sie sich an die nationale Datenschutzbehörde (Ministerium für Justiz und Menschenrechte) wenden.` },
      { titulo: `8. Sicherheit und Speicherung`, texto: `Das Personal meldet sich mit eigenem Konto je nach Rolle an. Auf Ihrem Gerät nutzen wir den Sitzungsspeicher des Browsers, eine Kopie der Karte und offline die noch nicht gesendete Bestellung (mit den angegebenen Allergien) bis zum Versand; keine Werbe- oder Tracking-Cookies.` },
      { titulo: `9. Änderungen`, texto: `Ändert sich diese Erklärung, bitten wir beim nächsten Besuch erneut um Ihre Zustimmung.` },
    ],
  },
};
