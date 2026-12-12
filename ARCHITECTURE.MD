
sequenceDiagram
    actor Attendee
    participant Web as Reune Web
    participant API as Reune Backend
    participant DB as PostgreSQL
    participant Wallet as Wallet / Signer
    participant LSP as Hosted LSP
    participant Fiber as Fiber Network
    participant CKB as CKB

    Attendee->>Web: Select ticket
    Web->>API: Create order
    API->>DB: Reserve inventory with expiry
    DB-->>API: Reservation confirmed

    API->>Fiber: Create payment request
    API-->>Web: Return payment request

    Web->>Wallet: Request payment authorization
    Wallet->>LSP: Authorize payment operation
    LSP->>Fiber: Route payment
    Fiber-->>LSP: Payment result
    LSP-->>Wallet: Payment result

    Fiber-->>API: Settlement notification
    API->>Fiber: Verify final settlement

    alt Payment confirmed
        API->>DB: Mark order PAID
        API->>CKB: Issue ticket
        alt Ticket issuance confirmed
            CKB-->>API: Ticket confirmed
            API->>DB: Mark TICKET_ISSUED
            API-->>Web: Return ticket
            Web-->>Attendee: Display ticket and QR
        else Ticket issuance failed
            API->>DB: Mark ISSUANCE_FAILED
            Note over API,DB: Retry or reconcile without charging again
        end
    else Payment failed or expired
        API->>DB: Mark payment failed
        API->>DB: Release reservation when safe
    end
