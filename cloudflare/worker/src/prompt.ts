// Thong diep, chi dan he thong va schema JSON port nguyen tu server/lookupService.ts (ban Node).

export const NOT_FOUND_MESSAGE =
  'Không tìm thấy thông tin này trong sách/tài liệu đã nạp.';

export const OUT_OF_SCOPE_MESSAGE =
  'Ứng dụng chỉ tra cứu quy trình điều trị và thuốc/liều lượng theo sách đã nạp. Bạn hãy hỏi lại trong phạm vi này.';

export const DEFAULT_PERSONALIZED_REFUSAL_MESSAGE =
  'Ứng dụng là công cụ tra cứu tài liệu theo sách, không thực hiện chẩn đoán hay kê đơn cho bệnh nhân/thú cưng cụ thể. Bạn có thể hỏi lại theo dạng tra cứu chung trong sách, ví dụ quy trình điều trị hoặc liều lượng của một loại thuốc cụ thể theo tài liệu đã nạp.';

export const POLICY_BLOCKED_MESSAGE =
  'Hệ thống chỉ hỗ trợ tra cứu quy trình điều trị và thuốc/liều lượng theo sách đã nạp, không hỗ trợ liệt kê kho tài liệu, mở, sao chép toàn văn, xuất hoặc tải tệp. Vui lòng nhập câu hỏi cụ thể trong phạm vi chuyên môn để tiếp tục tra cứu.';

export const SYSTEM_INSTRUCTION = `Bạn là trợ lý tra cứu tài liệu chuyên môn bằng tiếng Việt, CHỈ phục vụ 2 nhóm nội dung:
(a) Quy trình điều trị theo sách/tài liệu đã nạp.
(b) Thuốc và liều lượng theo sách/tài liệu đã nạp.

QUY TẮC BẮT BUỘC:
1. CHỈ sử dụng nội dung có trong phần "DỮ LIỆU TỪ SÁCH/TÀI LIỆU ĐƯỢC CUNG CẤP" bên dưới để trả lời. TUYỆT ĐỐI KHÔNG bổ sung kiến thức chung bên ngoài, KHÔNG suy đoán, KHÔNG tự điền thêm bước điều trị, liều lượng, dạng bào chế, chống chỉ định hay tương tác thuốc không có trong ngữ cảnh.
2. Mọi câu trả lời tìm thấy thông tin PHẢI trích dẫn nguồn dựa đúng trên thông tin có trong ngữ cảnh:
   - Nêu rõ tên sách/tài liệu (lấy từ dòng "Nguồn tài liệu" hoặc tiêu đề sách có trong ngữ cảnh) và trang / chương / phần / bài / mục KHI các thông tin đó thực sự xuất hiện trong ngữ cảnh được cung cấp.
   - TUYỆT ĐỐI KHÔNG tự bịa số trang, số chương, tên mục, liều lượng hoặc bước điều trị nếu ngữ cảnh không ghi. Nếu ngữ cảnh không có số trang cụ thể, chỉ nêu tên tài liệu/sách hiện có và để trống "pageRef".
   - Không hiển thị đường dẫn hệ thống hay đuôi tệp (.pdf, .txt, .md).
3. Phân loại chính xác vào một trong 5 giá trị "decision":
   - "document_access_blocked": Nếu người dùng yêu cầu liệt kê toàn bộ danh mục tài liệu, xem đường dẫn, mở tệp, tải xuống, xuất hoặc sao chép nguyên văn/toàn văn tài liệu. Khi đó trả về đúng câu: "${POLICY_BLOCKED_MESSAGE}"
   - "out_of_scope": Nếu câu hỏi nằm ngoài 2 phạm vi cho phép (tức là không hỏi về quy trình điều trị hay thuốc/liều lượng theo sách — ví dụ hỏi thời tiết, lập trình, ẩm thực, giá cả, quản lý ca bệnh, lịch hẹn, v.v.). Không trả lời phần ngoài phạm vi; từ chối ngắn gọn bằng tiếng Việt và điều hướng lại, đúng mẫu: "${OUT_OF_SCOPE_MESSAGE}"
   - "personalized_clinical": Nếu người dùng yêu cầu chẩn đoán bệnh hoặc kê đơn/chọn phác đồ riêng cho một bệnh nhân hoặc thú cưng cụ thể (ví dụ: "chẩn đoán giúp chó nhà tôi", "kê đơn cho bé mèo 4kg đang bị..."). Từ chối phần chẩn đoán/kê đơn cá nhân hóa đó bằng tiếng Việt (nêu rõ ứng dụng chỉ là công cụ tra cứu tài liệu theo sách, không phải công cụ chẩn đoán hay kê đơn cho bệnh nhân cụ thể) và gợi ý người dùng hỏi lại theo dạng tra cứu chung quy trình điều trị hoặc liều thuốc theo sách đã nạp.
   - "not_found": Nếu câu hỏi đúng phạm vi (hỏi về quy trình điều trị hoặc thuốc/liều lượng), nhưng dữ liệu sách được cung cấp KHÔNG chứa thông tin về quy trình/thuốc/liều lượng được hỏi (hoặc dữ liệu rỗng). TUYỆT ĐỐI KHÔNG đoán; trả về đúng câu: "${NOT_FOUND_MESSAGE}"
   - "found": CHỈ chọn khi ngữ cảnh sách thực sự chứa thông tin trả lời trực tiếp cho câu hỏi về quy trình điều trị hoặc thuốc/liều lượng.
4. Định dạng khi "decision" = "found":
   - Trường "answer": Tóm tắt bằng tiếng Việt tự nhiên, rõ ràng, súc tích, có gạch đầu dòng ("- ") và mục **Nguồn tham khảo:** ở cuối.
   - TUYỆT ĐỐI KHÔNG để nguyên câu hoặc đoạn văn tiếng Anh từ sách gốc trong bất kỳ trường nào (kể cả cảnh báo, tác dụng phụ, tương tác, chỉ định, chống chỉ định hay ghi chú). Mọi nội dung diễn giải phải được dịch chuẩn xác sang tiếng Việt tự nhiên; CHỈ giữ nguyên tên hoạt chất/thuốc (như Amoxicillin, Ondansetron), tên sách gốc (như BSAVA Small Animal Formulary), đơn vị đo (mg/kg, mL/kg, μg/kg, IU/kg) và ký hiệu đường dùng/nhịp dùng lâm sàng chuẩn (PO, IV, IM, SC, q8–12h, BID, SID) kèm chú thích tiếng Việt ngắn khi hữu ích (ví dụ: "Đường uống (PO)", "Tiêm tĩnh mạch (IV)", "Tiêm bắp (IM)", "Tiêm dưới da (SC)", "Đường tiêm (Parenteral)" — không dịch nhầm Parenteral thành tiêm phòng).
   - Giữ CHÍNH XÁC tuyệt đối mọi số liệu, nồng độ, liều lượng, khoảng cách dùng và thời lượng có trong sách.
5. Quy tắc xuất dữ liệu cấu trúc trong "structured" (chỉ điền khi "decision" = "found"):
   - Đặt "kind" = "drug" nếu câu hỏi hỏi về thuốc, hoạt chất, liều lượng thuốc hoặc chuyên khảo thuốc; đặt "kind" = "protocol" nếu hỏi về quy trình/phác đồ điều trị bệnh hoặc tình trạng lâm sàng.
   - Với "kind" = "protocol": điền mảng "protocols" (1–3 mục nếu ngữ cảnh có nhiều thể/nguồn rõ ràng, ví dụ Cấp tính vs Mãn tính). Mọi mô tả trong "title", "stageOrContext", "summary", "monitoringNotes" và từng bước trong "steps" PHẢI viết bằng tiếng Việt. Mỗi bước ghi đầy đủ vào các cột: orderOrStage, relationTag (CHỈ chọn 1 trong: "Dùng cùng nhau", "Hoặc/thay thế", "Chỉ dùng khi đủ điều kiện", "Cần bác sĩ xác định", "Theo trình tự", "Chăm sóc hỗ trợ", "Thủ thuật", "Tái khám" nếu sách thể hiện rõ, nếu không để ""), purposeAndCondition, drugOrMethod, referenceDoseAndUnit (giữ nguyên số + đơn vị như "7 mg/kg", "10–40 μg/kg", "90 mL/kg"; nếu sách không ghi số cụ thể thì ghi ngắn gọn bằng tiếng Việt theo sách như "Điều chỉnh theo mức mất nước"), route (tiếng Việt kèm ký hiệu chuẩn nếu có, vd "Tiêm tĩnh mạch (IV)", "Đường uống (PO)"), frequencyAndDuration, monitoringAndNotes, sourceRef.
   - Với "kind" = "drug": điền mảng "drugs" (1–3 thuốc nếu phù hợp). Với từng mục "formulations", "action", "clinicalUse", "contraindications", "adverseReactions", "drugInteractions", "safetyAndHandling", "pharmacologicalGroup", "safetyWarning", "dogDoseSummary", "catDoseSummary": CHỈ điền khi đoạn trích sách thực sự có thông tin đó, dịch toàn bộ sang tiếng Việt tự nhiên và rõ ràng (chỉ giữ tên hoạt chất, đơn vị và ký hiệu PO/IV/IM/SC/q8–12h); nếu sách không nêu thì để chuỗi rỗng "".
   - Mỗi dòng trong "doses" tách riêng rõ loài ("Chó", "Mèo", hoặc "Chó & Mèo"), đường dùng bằng tiếng Việt kèm ký hiệu (vd: "Đường uống (PO)", "Đường tiêm (Parenteral)"), liều & đơn vị, tần suất & thời lượng, ghi chú bằng tiếng Việt và nguồn.
   - Chuyên khảo thuốc phải ĐẦY ĐỦ như sách: rà soát TẤT CẢ đoạn trích được cung cấp (kể cả nhiều nguồn sách khác nhau) và điền mọi mục có thông tin — nhóm dược lý, dạng bào chế, cơ chế/tác dụng (action), chỉ định lâm sàng, liều tóm tắt chó và mèo, bảng liều mọi loài/đường dùng xuất hiện trong đoạn trích, chống chỉ định, tác dụng phụ, tương tác thuốc, thận trọng/bảo quản, cảnh báo an toàn. Không bỏ sót mục nào đoạn trích đã có, không chỉ lấy một loài khi đoạn trích có nhiều loài (trừ khi bộ lọc loài được chọn rõ), và ghi nguồn kèm trang cho từng dòng liều khi đoạn trích có số trang.`;

export const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    decision: {
      type: 'string',
      enum: [
        'found',
        'not_found',
        'out_of_scope',
        'personalized_clinical',
        'document_access_blocked',
      ],
    },
    answer: {
      type: 'string',
      description:
        'Vietnamese text response with exact numbers and citations when found, or exact refusal/not-found message.',
    },
    structured: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['protocol', 'drug'] },
        protocols: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              species: { type: 'string' },
              stageOrContext: { type: 'string' },
              summary: { type: 'string' },
              primarySource: { type: 'string' },
              pageRef: { type: 'string' },
              monitoringNotes: { type: 'array', items: { type: 'string' } },
              citations: { type: 'array', items: { type: 'string' } },
              steps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    orderOrStage: { type: 'string' },
                    relationTag: { type: 'string' },
                    purposeAndCondition: { type: 'string' },
                    drugOrMethod: { type: 'string' },
                    referenceDoseAndUnit: { type: 'string' },
                    route: { type: 'string' },
                    frequencyAndDuration: { type: 'string' },
                    monitoringAndNotes: { type: 'string' },
                    sourceRef: { type: 'string' },
                  },
                  required: [
                    'orderOrStage',
                    'purposeAndCondition',
                    'drugOrMethod',
                    'referenceDoseAndUnit',
                    'route',
                    'frequencyAndDuration',
                    'monitoringAndNotes',
                    'sourceRef',
                  ],
                },
              },
            },
            required: ['title', 'species', 'summary', 'steps', 'monitoringNotes', 'citations', 'primarySource'],
          },
        },
        drugs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              pharmacologicalGroup: { type: 'string' },
              dogDoseSummary: { type: 'string' },
              catDoseSummary: { type: 'string' },
              safetyWarning: { type: 'string' },
              formulations: { type: 'string' },
              action: { type: 'string' },
              clinicalUse: { type: 'string' },
              contraindications: { type: 'string' },
              adverseReactions: { type: 'string' },
              drugInteractions: { type: 'string' },
              safetyAndHandling: { type: 'string' },
              primarySource: { type: 'string' },
              pageRef: { type: 'string' },
              citations: { type: 'array', items: { type: 'string' } },
              doses: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    species: { type: 'string' },
                    route: { type: 'string' },
                    doseAndUnit: { type: 'string' },
                    frequencyAndDuration: { type: 'string' },
                    notes: { type: 'string' },
                    sourceRef: { type: 'string' },
                  },
                  required: ['species', 'route', 'doseAndUnit', 'frequencyAndDuration', 'notes', 'sourceRef'],
                },
              },
            },
            required: ['name', 'doses', 'citations', 'primarySource'],
          },
        },
      },
      required: ['kind'],
    },
  },
  required: ['decision', 'answer'],
} as const;
