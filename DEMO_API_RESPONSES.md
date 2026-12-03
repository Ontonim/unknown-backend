# API response udahoron (demo data theke)

Banano: 2026-12-01, `npm run demo:data`. Prottek-ta asol request ar answer. Token, password ar signed link lukano; lomba list-er prothom 3 ta.

Base URL `<server>/api`. Money integer USD cents. Somoy ISO 8601 UTC. Puro endpoint list: server-er `/docs`.

## Suchi

- **1-3. Sign-up (investor)**
  - 1. Register
  - 2. OTP verify (TokenResponse)
- **4, 5, 6. Sign-in ar session**
  - 4. Login
  - 5. Refresh
  - 5a. Logout
  - 6. Me
  - Error udahoron: bhul password
  - Error udahoron: validation
- **9-15. Public site**
  - 9. Opportunities
  - 10. Opportunity detail
  - 12. Live panel
  - 13. Stats
  - 14. Platform
  - 15. Company application
- **18-23. Identity check**
  - 18. KYC (shuru-te)
  - 19. Personal
  - 20. Address
  - 21. Document
  - 22. Selfie
  - 23. Submit
- **Admin: identity check review (A75-A78)**
  - A75. Queue
  - Reject reasons
  - A76. Review
  - A77. Approve
  - A78. Reject
  - 18. KYC (rejected obostha, demo_rejected)
  - 18. KYC (approved)
  - 11. Data room document (approved KYC)
- **36, 37, A105. Deposit**
  - Test: shob coin pair khola (admin)
  - 16. Wallet summary (faka)
  - 36. Deposit options
  - 37. Deposit address (BNB Chain)
  - Error udahoron: kyc_required
  - A105. Fake deposit $10,000
- **24-33. Browse**
  - 32. Watchlist save
  - 24. Products
  - 24. Products (filter)
  - 25. Product detail
  - 25a. Document link
  - 26. Unit value 1D
  - 26. Unit value 1M
  - 27. Sales 30D
  - 27. Sales 6M
- **29, 30, A63. Update ar prosno**
  - A63. Company update post (admin)
  - 29. Updates
  - 30a. Ask a question
  - 30. Questions
  - 31. Company
  - 32a. Watchlist
- **28, 44-46. Invest**
  - 28. Estimate (low risk)
  - 28. Estimate (high risk)
  - 44. Invest
  - A104. Test: ekhuni payout (labh)
  - A42. Campaign pause (admin)
  - Error udahoron: campaign_paused
  - A43. Campaign resume (admin)
  - 46. Auto-renew off
  - 45. Cancel (15 minute-er moddhe)
  - Error udahoron: below_minimum
  - Error udahoron: insufficient_funds
- **47-50. Portfolio**
  - 16. Wallet summary
  - 47. Portfolio summary
  - 48. Active
  - 48. Completed
  - 48. Cancelled
  - 49. Investment (paid out + renewed)
  - 49. Investment (calculating)
  - 50. Events
  - 33. Home
- **Admin: payout (A54, A99-A101, A103)**
  - A99. Stuck payouts
  - A100. Payout preview (dryRun)
  - A54. Flag kora sales period release
  - A103. Test: timer shesh
  - A101. Admin cancel
  - Payout correction preview
- **38-43. Withdrawal address ar withdraw**
  - 42. Add address
  - 42a. Confirm address
  - 41. Saved addresses (ready + cooling_off)
  - 43. Remove address
  - 38. Quote
  - 39. Withdraw (SMS code)
  - 40. Confirm code
- **Admin: withdrawal review (A87-A95)**
  - A87. Review queue
  - A88. Review
  - A89. Approve
  - Test: withdraw shesh
  - A91. Reject
  - A92. Hold
  - A94. Coin settings
  - A95. Coin setting change
  - 34. History
  - 35. Transaction
- **closing_soon, A111 message**
  - A111. Message preview (dryRun)
  - A111. Message send
  - A111. Sent messages
- **51-53. Notification**
  - 17. Unread count
  - 51. Notifications
  - 52. Mark read
  - 53. Email settings
  - 53. Email settings save
- **54, 55. Statement**
  - 54. Statements
  - 55. Download link (5 minute)
- **56-59. Security**
  - 56. Devices
  - 56. Sign out a device
  - 57. Two-step setup
  - 57. Two-step confirm
  - 59. Login (two-step chalu: challenge)
  - 59. Login code
  - 58. Password change
  - 7. Password forgot
  - 8. Password reset
- **Frozen account**
  - 6. Me (frozen)
  - Error udahoron: account_frozen

## 1-3. Sign-up (investor)

### 1. Register

`POST /api/auth/register`

Request:

```json
{
  "username": "demo_investor",
  "password": "<password>",
  "confirmPassword": "<confirmPassword>",
  "mobile": "+8801700000201",
  "role": "USER"
}
```


Response `201`:

```json
{
  "publicId": "3681579358",
  "username": "demo_investor",
  "role": "USER",
  "mobile": "+880*******201",
  "otpExpiresInSec": 300,
  "resendAfterSec": 60,
  "devOtp": "123456"
}
```

### 2. OTP verify (TokenResponse)

`POST /api/auth/otp/verify`

Request:

```json
{
  "mobile": "+8801700000201",
  "code": "123456"
}
```


Response `200`:

```json
{
  "tokenType": "Bearer",
  "accessToken": "<accessToken>",
  "expiresIn": 900,
  "refreshToken": "<refreshToken>",
  "user": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "publicId": "3681579358",
    "username": "demo_investor",
    "mobile": "+8801700000201",
    "role": "USER",
    "status": "ACTIVE",
    "createdAt": "2026-12-01T19:08:14.921Z",
    "kycStatus": "not_started",
    "twoFactorEnabled": false,
    "accountStatus": "active",
    "platformNotice": null,
    "actingAs": null
  }
}
```

## 4, 5, 6. Sign-in ar session

### 4. Login

`POST /api/auth/login`

Request:

```json
{
  "username": "demo_investor",
  "password": "<password>",
  "role": "USER"
}
```


Response `200`:

```json
{
  "tokenType": "Bearer",
  "accessToken": "<accessToken>",
  "expiresIn": 900,
  "refreshToken": "<refreshToken>",
  "user": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "publicId": "3681579358",
    "username": "demo_investor",
    "mobile": "+8801700000201",
    "role": "USER",
    "status": "ACTIVE",
    "createdAt": "2026-12-01T19:08:14.921Z",
    "kycStatus": "not_started",
    "twoFactorEnabled": false,
    "accountStatus": "active",
    "platformNotice": null,
    "actingAs": null
  }
}
```

### 5. Refresh

`POST /api/auth/refresh`

Request:

```json
{
  "refreshToken": "<refreshToken>"
}
```


Response `200`:

```json
{
  "tokenType": "Bearer",
  "accessToken": "<accessToken>",
  "expiresIn": 900,
  "refreshToken": "<refreshToken>",
  "user": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "publicId": "3681579358",
    "username": "demo_investor",
    "mobile": "+8801700000201",
    "role": "USER",
    "status": "ACTIVE",
    "createdAt": "2026-12-01T19:08:14.921Z",
    "kycStatus": "not_started",
    "twoFactorEnabled": false,
    "accountStatus": "active",
    "platformNotice": null,
    "actingAs": null
  }
}
```

### 5a. Logout

`POST /api/auth/logout`

Request:

```json
{
  "refreshToken": "<refreshToken>"
}
```


Response `204` (body nai)

### 6. Me

`GET /api/me`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
  "publicId": "3681579358",
  "username": "demo_investor",
  "mobile": "+8801700000201",
  "role": "USER",
  "status": "ACTIVE",
  "createdAt": "2026-12-01T19:08:14.921Z",
  "kycStatus": "not_started",
  "twoFactorEnabled": false,
  "accountStatus": "active",
  "platformNotice": null,
  "actingAs": null,
  "mobileVerifiedAt": "2026-12-01T19:08:20.378Z",
  "lastLoginAt": "2026-12-01T19:09:17.909Z"
}
```

### Error udahoron: bhul password

`POST /api/auth/login`

Request:

```json
{
  "username": "demo_investor",
  "password": "<password>"
}
```


Response `401`:

```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "That username and password don't match."
  }
}
```

### Error udahoron: validation

`POST /api/auth/register`

Request:

```json
{}
```


Response `422`:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Please check the highlighted fields.",
    "details": {
      "username": [
        "Enter a username."
      ],
      "password": [
        "Enter a password."
      ],
      "confirmPassword": [
        "Type the password again."
      ],
      "mobile": [
        "Enter your mobile number."
      ]
    }
  }
}
```

## 9-15. Public site

### 9. Opportunities

`GET /api/opportunities?status=open&sort=closing&limit=50`



Response `200`:

```json
{
  "summary": {
    "openCount": 6,
    "targetTotalCents": 1030000000,
    "raisedTotalCents": 607300000,
    "investorCount": 2356
  },
  "data": [
    {
      "slug": "tidewater-logistics",
      "name": "Tidewater Logistics",
      "initials": "TL",
      "logoUrl": null,
      "sector": "logistics",
      "city": "Chattogram",
      "country": "BD",
      "summary": "Port-side fleet and warehousing with signed multi-year contracts.",
      "instrument": "asset_backed_note",
      "projectedReturn": {
        "minPercent": 11,
        "maxPercent": 14
      },
      "termMonths": 24,
      "minInvestmentCents": 25000,
      "targetRaiseCents": 80000000,
      "raisedCents": 77600000,
      "investorCount": 301,
      "risk": "moderate",
      "status": "open",
      "opensAt": "2026-11-11T19:07:05Z",
      "closesAt": "2026-12-05T19:00:00Z"
    },
    {
      "slug": "northwind-agritech",
      "name": "Northwind Agritech",
      "initials": "NA",
      "logoUrl": null,
      "sector": "agriculture",
      "city": "Nakuru",
      "country": "KE",
      "summary": "Cold-chain storage network cutting post-harvest loss for 9,000 farmers.",
      "instrument": "revenue_share_note",
      "projectedReturn": {
        "minPercent": 14,
        "maxPercent": 18
      },
      "termMonths": 36,
      "minInvestmentCents": 50000,
      "targetRaiseCents": 120000000,
      "raisedCents": 91200000,
      "investorCount": 418,
      "risk": "moderate",
      "status": "open",
      "opensAt": "2026-11-11T19:07:05Z",
      "closesAt": "2026-12-13T19:00:00Z"
    },
    {
      "slug": "meridian-textiles",
      "name": "Meridian Textiles",
      "initials": "MT",
      "logoUrl": null,
      "sector": "manufacturing",
      "city": "Gazipur",
      "country": "BD",
      "summary": "Certified sustainable knitwear maker adding a recycling line.",
      "instrument": "revenue_share_note",
      "projectedReturn": {
        "minPercent": 13,
        "maxPercent": 16
      },
      "termMonths": 48,
      "minInvestmentCents": 100000,
      "targetRaiseCents": 300000000,
      "raisedCents": 216000000,
      "investorCount": 744,
      "risk": "elevated",
      "status": "open",
      "opensAt": "2026-11-11T19:07:05Z",
      "closesAt": "2026-12-19T19:00:00Z"
    },
    "... aro 3 ta ei shape-er"
  ],
  "nextCursor": null
}
```

### 10. Opportunity detail

`GET /api/opportunities/tidewater-logistics`



Response `200`:

```json
{
  "slug": "tidewater-logistics",
  "name": "Tidewater Logistics",
  "initials": "TL",
  "logoUrl": null,
  "sector": "logistics",
  "city": "Chattogram",
  "country": "BD",
  "summary": "Port-side fleet and warehousing with signed multi-year contracts.",
  "instrument": "asset_backed_note",
  "projectedReturn": {
    "minPercent": 11,
    "maxPercent": 14
  },
  "termMonths": 24,
  "minInvestmentCents": 25000,
  "targetRaiseCents": 80000000,
  "raisedCents": 77600000,
  "investorCount": 301,
  "risk": "moderate",
  "status": "open",
  "opensAt": "2026-11-11T19:07:05Z",
  "closesAt": "2026-12-05T19:00:00Z",
  "founded": 2014,
  "employees": 340,
  "overview": "Tidewater provides container haulage and bonded warehousing next to the port. The raise finances 40 new trucks already committed under three-year contracts with exporters.",
  "highlights": [
    "Note secured on the financed vehicles",
    "Contracted revenue covers 1.8× debt service",
    "Ten years of profitable trading"
  ],
  "risks": [
    "Port congestion can reduce fleet utilisation",
    "Customer concentration: top three clients are 46% of revenue",
    "Fuel price volatility"
  ],
  "useOfFunds": [
    {
      "label": "Fleet purchase",
      "percent": 80
    },
    {
      "label": "Telematics & maintenance",
      "percent": 12
    },
    {
      "label": "Working capital",
      "percent": 8
    }
  ],
  "financials": [
    {
      "label": "Revenue (FY24)",
      "value": "$6.8M"
    },
    {
      "label": "Gross margin",
      "value": "28%"
    },
    {
      "label": "EBITDA",
      "value": "$1.1M"
    },
    "... aro 1 ta ei shape-er"
  ],
  "quarterlyRevenue": [
    {
      "period": "2024-Q1",
      "revenueCents": 34200000,
      "audited": true
    },
    {
      "period": "2024-Q2",
      "revenueCents": 38400000,
      "audited": true
    },
    {
      "period": "2024-Q3",
      "revenueCents": 42600000,
      "audited": true
    },
    "... aro 1 ta ei shape-er"
  ],
  "diligence": [
    {
      "stage": "document_verification",
      "result": "passed",
      "completedAt": "2026-10-17T19:07:05Z"
    },
    {
      "stage": "business_kyb",
      "result": "passed",
      "completedAt": "2026-10-22T19:07:05Z"
    },
    {
      "stage": "financial_review",
      "result": "passed",
      "completedAt": "2026-10-27T19:07:05Z"
    },
    "... aro 2 ta ei shape-er"
  ],
  "documents": [
    {
      "id": "doc_01M8SG22N6T7SQGKM971ZKW4GH",
      "title": "Diligence report",
      "type": "pdf",
      "sizeBytes": 622,
      "locked": true
    },
    {
      "id": "doc_01M8SG22N7BQ543TBJVMWN386A",
      "title": "Audited financial statements",
      "type": "pdf",
      "sizeBytes": 634,
      "locked": true
    },
    {
      "id": "doc_01M8SG22N7T0KYJ4Z4GAZT9AQF",
      "title": "Investment agreement",
      "type": "pdf",
      "sizeBytes": 626,
      "locked": true
    }
  ]
}
```

### 12. Live panel

`GET /api/live`



Response `200`:

```json
{
  "updatedAt": "2026-12-01T19:09:31Z",
  "committedTodayCents": 548780,
  "investorsToday": 2,
  "flow": {
    "intervalSeconds": 5,
    "pointsCents": [
      0,
      0,
      0,
      "... aro 33 ta ei shape-er"
    ]
  },
  "nextClosing": {
    "slug": "tidewater-logistics",
    "name": "Tidewater Logistics",
    "closesAt": "2026-12-05T19:00:00Z",
    "fundedPercent": 97
  },
  "events": [
    {
      "investorCity": null,
      "amountCents": null,
      "text": "Tidewater Logistics passed 95% of its target",
      "id": "evt_01M8SG25CEMHV80BRTES18J8YH",
      "type": "milestone",
      "at": "2026-12-01T18:57:05Z",
      "opportunity": {
        "slug": "tidewater-logistics",
        "name": "Tidewater Logistics"
      }
    },
    {
      "investorCity": "Chattogram",
      "amountCents": 290000,
      "text": null,
      "id": "evt_01M8SG2FEQPGYFDCQY4T3V886V",
      "type": "commitment",
      "at": "2026-12-01T18:28:25Z",
      "opportunity": {
        "slug": "meridian-textiles",
        "name": "Meridian Textiles"
      }
    },
    {
      "investorCity": "Kuala Lumpur",
      "amountCents": 260000,
      "text": null,
      "id": "evt_01M8SG2110936ET1MDP9HR4KHS",
      "type": "commitment",
      "at": "2026-12-01T18:13:03Z",
      "opportunity": {
        "slug": "helix-diagnostics",
        "name": "Helix Diagnostics"
      }
    }
  ]
}
```

### 13. Stats

`GET /api/stats`



Response `200`:

```json
{
  "asOf": "2026-12-01",
  "raisedTotalCents": 607300000,
  "companiesFunded": 0,
  "verifiedInvestors": 744,
  "countries": 2,
  "medianDaysOpen": 0,
  "diligence": {
    "periodMonths": 24,
    "funnel": [
      {
        "stage": "document_verification",
        "title": "Document verification",
        "count": 6,
        "duration": "3–5 days"
      },
      {
        "stage": "business_kyb",
        "title": "Business & KYB checks",
        "count": 6,
        "duration": "5–7 days"
      },
      {
        "stage": "financial_review",
        "title": "Financial review",
        "count": 6,
        "duration": "7–10 days"
      },
      "... aro 2 ta ei shape-er"
    ],
    "declineReasons": []
  }
}
```

### 14. Platform

`GET /api/platform`



Response `200`:

```json
{
  "feePercentOfProfit": 2.5,
  "currency": "USD",
  "legalName": "Vestora Capital Ltd.",
  "regulator": "[Regulator name]",
  "licenceNumber": "[000000]",
  "escrowBank": "[Escrow bank]",
  "auditor": "[Audit firm]",
  "supportEmail": "support@vestora.example",
  "supportHours": "Sun–Thu, 9:00–18:00"
}
```

### 15. Company application

`POST /api/companies/applications`

Request:

```json
{
  "company": {
    "name": "Demo SunHarvest Ltd",
    "country": "BD",
    "registrationNumber": "DEMO-231540",
    "website": "https://sunharvest.example",
    "sector": "energy",
    "annualRevenueBand": "1m_5m",
    "raiseBand": "250k_1m"
  },
  "contact": {
    "fullName": "Nadia Karim",
    "jobTitle": "CEO",
    "email": "demo5372@example.com",
    "phone": "+8801700000999"
  },
  "confirmedAuthorised": true,
  "acceptedTerms": true
}
```


Response `201`:

```json
{
  "applicationId": "app_01M8SG6DT76QPJ0NBBE0BG27FX",
  "reference": "APP-2026-0001",
  "status": "received"
}
```

## 18-23. Identity check

### 18. KYC (shuru-te)

`GET /api/kyc`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "status": "not_started",
  "rejection": null,
  "personal": null,
  "address": null,
  "document": null,
  "selfie": null,
  "submittedAt": null,
  "reviewedAt": null
}
```

### 19. Personal

`PUT /api/kyc/personal`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "fullName": "Amina Rahman",
  "dateOfBirth": "1992-04-21",
  "nationality": "BD"
}
```


Response `200`:

```json
{
  "status": "not_started",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": null,
  "document": null,
  "selfie": null,
  "submittedAt": null,
  "reviewedAt": null
}
```

### 20. Address

`PUT /api/kyc/address`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "line1": "12 Lake Road",
  "line2": null,
  "city": "Dhaka",
  "postcode": "1212",
  "country": "BD"
}
```


Response `200`:

```json
{
  "status": "not_started",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": null,
  "selfie": null,
  "submittedAt": null,
  "reviewedAt": null
}
```

### 21. Document

`POST /api/kyc/document`  
`Authorization: Bearer <accessToken>`


Request: `multipart/form-data` (type, front, back)

Response `200`:

```json
{
  "status": "not_started",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:09:45Z"
  },
  "selfie": null,
  "submittedAt": null,
  "reviewedAt": null
}
```

### 22. Selfie

`POST /api/kyc/selfie`  
`Authorization: Bearer <accessToken>`


Request: `multipart/form-data` (selfie)

Response `200`:

```json
{
  "status": "not_started",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:09:45Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:09:48Z"
  },
  "submittedAt": null,
  "reviewedAt": null
}
```

### 23. Submit

`POST /api/kyc/submit`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "returnProductSlug": "dhaka-tea-co-premium-blend"
}
```


Response `200`:

```json
{
  "status": "pending",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:09:45Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:09:48Z"
  },
  "submittedAt": "2026-12-01T19:09:51Z",
  "reviewedAt": null
}
```

## Admin: identity check review (A75-A78)

### A75. Queue

`GET /api/admin/kyc?status=pending`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "investorId": "165e5672-efde-4423-b9d5-06c48fde5acf",
      "fullName": "Amina Rahman",
      "country": "BD",
      "documentType": "national_id",
      "submittedAt": "2026-12-01T19:09:51Z",
      "waitingHours": 0,
      "flags": []
    },
    {
      "investorId": "aa21a153-a927-4daa-be82-8258e662d1f0",
      "fullName": "Bashir Ahmed",
      "country": "BD",
      "documentType": "national_id",
      "submittedAt": "2026-12-01T19:10:07Z",
      "waitingHours": 0,
      "flags": []
    },
    {
      "investorId": "4e1702b5-0292-4518-a34a-8ff51b4db1b4",
      "fullName": "Chaiti Das",
      "country": "BD",
      "documentType": "national_id",
      "submittedAt": "2026-12-01T19:10:23Z",
      "waitingHours": 0,
      "flags": []
    },
    "... aro 3 ta ei shape-er"
  ],
  "nextCursor": null,
  "total": 6
}
```

### Reject reasons

`GET /api/admin/kyc/reject-reasons`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
[
  {
    "reasonCode": "document_blurry",
    "reason": "The photo of your ID is blurry.",
    "redoStep": "document"
  },
  {
    "reasonCode": "document_cut_off",
    "reason": "Part of your ID is cut off in the photo.",
    "redoStep": "document"
  },
  {
    "reasonCode": "document_expired",
    "reason": "Your ID has expired.",
    "redoStep": "document"
  },
  "... aro 4 ta ei shape-er"
]
```

### A76. Review

`GET /api/admin/kyc/165e5672-efde-4423-b9d5-06c48fde5acf`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "status": "pending",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:09:45Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:09:48Z"
  },
  "submittedAt": "2026-12-01T19:09:51Z",
  "reviewedAt": null,
  "images": {
    "documentFront": {
      "url": "http://localhost:4000/v1/files/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/a8664c36-643b-4f8c-af36-ae54f12f1d52.png?expires=1796152577&name=document-front.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:17Z"
    },
    "documentBack": {
      "url": "http://localhost:4000/v1/files/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/4f4edd3e-d5c6-44b1-8441-6a2e6ebaa07b.png?expires=1796152577&name=document-back.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:17Z"
    },
    "selfie": {
      "url": "http://localhost:4000/v1/files/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/b181b3ae-cfc9-4665-a1d3-f5f6d95643e3.png?expires=1796152577&name=selfie.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:17Z"
    }
  },
  "documentNumber": null,
  "ageYears": 34,
  "returnProductSlug": "dhaka-tea-co-premium-blend",
  "flags": [],
  "history": []
}
```

### A77. Approve

`POST /api/admin/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/approve`  
`Authorization: Bearer <accessToken>`

Request:

```json
{}
```


Response `200`:

```json
{
  "status": "approved",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:09:45Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:09:48Z"
  },
  "submittedAt": "2026-12-01T19:09:51Z",
  "reviewedAt": "2026-12-01T19:11:18Z",
  "images": {
    "documentFront": {
      "url": "http://localhost:4000/v1/files/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/a8664c36-643b-4f8c-af36-ae54f12f1d52.png?expires=1796152582&name=document-front.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:22Z"
    },
    "documentBack": {
      "url": "http://localhost:4000/v1/files/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/4f4edd3e-d5c6-44b1-8441-6a2e6ebaa07b.png?expires=1796152582&name=document-back.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:22Z"
    },
    "selfie": {
      "url": "http://localhost:4000/v1/files/kyc/165e5672-efde-4423-b9d5-06c48fde5acf/b181b3ae-cfc9-4665-a1d3-f5f6d95643e3.png?expires=1796152582&name=selfie.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:22Z"
    }
  },
  "documentNumber": null,
  "ageYears": 34,
  "returnProductSlug": "dhaka-tea-co-premium-blend",
  "flags": [],
  "history": [
    {
      "status": "approved",
      "reason": null,
      "by": {
        "kind": "admin",
        "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
        "name": "demo_admin",
        "onBehalfOf": null
      },
      "at": "2026-12-01T19:11:19Z"
    }
  ]
}
```

### A78. Reject

`POST /api/admin/kyc/cc556a7b-c4bc-4630-a126-f6f846dd2584/reject`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reasonCode": "document_blurry"
}
```


Response `200`:

```json
{
  "status": "rejected",
  "rejection": {
    "reason": "The photo of your ID is blurry.",
    "redoStep": "document"
  },
  "personal": {
    "fullName": "Dipu Karim",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:10:32Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:10:35Z"
  },
  "submittedAt": "2026-12-01T19:10:39Z",
  "reviewedAt": "2026-12-01T19:11:36Z",
  "images": {
    "documentFront": {
      "url": "http://localhost:4000/v1/files/kyc/cc556a7b-c4bc-4630-a126-f6f846dd2584/3f55d500-be84-4ec3-be22-406dc4b0e571.png?expires=1796152600&name=document-front.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:40Z"
    },
    "documentBack": {
      "url": "http://localhost:4000/v1/files/kyc/cc556a7b-c4bc-4630-a126-f6f846dd2584/a7c38772-cf3d-41d1-a65a-0208ef98888a.png?expires=1796152600&name=document-back.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:40Z"
    },
    "selfie": {
      "url": "http://localhost:4000/v1/files/kyc/cc556a7b-c4bc-4630-a126-f6f846dd2584/5872e26f-bba5-491e-ac62-08380fa99cb9.png?expires=1796152600&name=selfie.png&signature=<signature>&inline=1",
      "expiresAt": "2026-12-01T19:16:40Z"
    }
  },
  "documentNumber": null,
  "ageYears": 34,
  "returnProductSlug": "dhaka-tea-co-premium-blend",
  "flags": [],
  "history": [
    {
      "status": "rejected",
      "reason": "The photo of your ID is blurry.",
      "by": {
        "kind": "admin",
        "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
        "name": "demo_admin",
        "onBehalfOf": null
      },
      "at": "2026-12-01T19:11:37Z"
    }
  ]
}
```

### 18. KYC (rejected obostha, demo_rejected)

`GET /api/kyc`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "status": "rejected",
  "rejection": {
    "reason": "The photo of your ID is blurry.",
    "redoStep": "document"
  },
  "personal": {
    "fullName": "Dipu Karim",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:10:32Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:10:35Z"
  },
  "submittedAt": "2026-12-01T19:10:39Z",
  "reviewedAt": "2026-12-01T19:11:36Z"
}
```

### 18. KYC (approved)

`GET /api/kyc`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "status": "approved",
  "rejection": null,
  "personal": {
    "fullName": "Amina Rahman",
    "dateOfBirth": "1992-04-21",
    "nationality": "BD"
  },
  "address": {
    "line1": "12 Lake Road",
    "line2": null,
    "city": "Dhaka",
    "postcode": "1212",
    "country": "BD"
  },
  "document": {
    "type": "national_id",
    "uploadedAt": "2026-12-01T19:09:45Z"
  },
  "selfie": {
    "uploadedAt": "2026-12-01T19:09:48Z"
  },
  "submittedAt": "2026-12-01T19:09:51Z",
  "reviewedAt": "2026-12-01T19:11:18Z"
}
```

### 11. Data room document (approved KYC)

`GET /api/opportunities/tidewater-logistics/documents/doc_01M8SG22N6T7SQGKM971ZKW4GH`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "url": "http://localhost:4000/v1/files/dataroom/doc_01M8SG22N6T7SQGKM971ZKW4GH.pdf?expires=1796153209&name=Diligence+report.pdf&signature=<signature>",
  "expiresAt": "2026-12-01T19:26:49Z"
}
```

## 36, 37, A105. Deposit

### Test: shob coin pair khola (admin)

`POST /api/admin/test/networks/open`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "opened": 6
}
```

### 16. Wallet summary (faka)

`GET /api/wallet/summary`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "currency": "USD",
  "totalCents": 0,
  "availableCents": 0,
  "lockedLowRiskCents": 0,
  "inHighRiskCents": 0,
  "pendingCents": 0,
  "unwithdrawnProfitCents": 0,
  "nextUnlockAt": null,
  "nextPayoutAt": null
}
```

### 36. Deposit options

`GET /api/wallet/deposit-options`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "currency": "USD",
  "options": [
    {
      "asset": "USDT",
      "network": "TRC20",
      "depositsOpen": true,
      "withdrawalsOpen": true,
      "minDepositCents": 2000,
      "minWithdrawalCents": 2000,
      "networkFeeCents": 100,
      "confirmationsRequired": null,
      "typicalMinutes": 3
    },
    {
      "asset": "USDT",
      "network": "ERC20",
      "depositsOpen": true,
      "withdrawalsOpen": true,
      "minDepositCents": 2000,
      "minWithdrawalCents": 2000,
      "networkFeeCents": 500,
      "confirmationsRequired": null,
      "typicalMinutes": 10
    },
    {
      "asset": "USDT",
      "network": "BEP20",
      "depositsOpen": true,
      "withdrawalsOpen": true,
      "minDepositCents": 2000,
      "minWithdrawalCents": 2000,
      "networkFeeCents": 50,
      "confirmationsRequired": null,
      "typicalMinutes": 3
    },
    "... aro 3 ta ei shape-er"
  ]
}
```

### 37. Deposit address (BNB Chain)

`GET /api/wallet/deposit-address?asset=USDT&network=BEP20`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "asset": "USDT",
  "network": "BEP20",
  "address": "0x16f86dcb7a0cf53a74a4010985e03988856c1910",
  "memo": null,
  "minDepositCents": 2000,
  "confirmationsRequired": null
}
```

### Error udahoron: kyc_required

`GET /api/wallet/deposit-address?asset=USDT&network=BEP20`  
`Authorization: Bearer <accessToken>`



Response `403`:

```json
{
  "error": {
    "code": "kyc_required",
    "message": "Complete your identity check to deposit."
  }
}
```

### A105. Fake deposit $10,000

`POST /api/admin/test/investors/165e5672-efde-4423-b9d5-06c48fde5acf/fake-deposit`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "asset": "USDT",
  "network": "BEP20",
  "amountCents": 1000000
}
```


Response `201`:

```json
{
  "id": "4844db06-fab5-42ce-b773-219376722208",
  "type": "deposit",
  "status": "pending",
  "currency": "USD",
  "amountCents": 1000000,
  "feeCents": 0,
  "reference": "DEP-12865104",
  "investmentId": null,
  "createdAt": "2026-12-01T19:12:07Z",
  "completedAt": null,
  "crypto": {
    "asset": "USDT",
    "network": "BEP20",
    "address": "0x16f86dcb7a0cf53a74a4010985e03988856c1910",
    "txHash": "2bc9e1420d348bd4272bdc497c50a4a42cd224bf81a4de98d1d0a14525de0a12",
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  }
}
```

## 24-33. Browse

### 32. Watchlist save

`PUT /api/watchlist/dhaka-tea-co-premium-blend`  
`Authorization: Bearer <accessToken>`



Response `204` (body nai)

### 24. Products

`GET /api/products`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "slug": "dhaka-tea-co-premium-blend",
      "name": "Premium tea blend",
      "imageUrl": null,
      "category": "food_and_drink",
      "company": {
        "slug": "dhaka-tea-co",
        "name": "Dhaka Tea Co",
        "logoUrl": null,
        "countries": [
          "BD",
          "GB"
        ]
      },
      "plans": [
        "high_risk",
        "low_risk"
      ],
      "estimate": {
        "minPercent": 0.11,
        "maxPercent": 0.17,
        "basis": "history_90d"
      },
      "unitsSold30d": 10333,
      "campaign": {
        "status": "live",
        "currency": "USD",
        "targetCapCents": 5000000,
        "poolCents": 3200000,
        "investorCount": 214,
        "startsAt": "2026-08-28T19:00:00Z",
        "endsAt": "2026-12-05T19:00:00Z"
      },
      "watched": true
    },
    {
      "slug": "sylhet-crafts-bamboo-lamp",
      "name": "Bamboo lamp",
      "imageUrl": null,
      "category": "home_and_furniture",
      "company": {
        "slug": "sylhet-crafts",
        "name": "Sylhet Crafts",
        "logoUrl": null,
        "countries": [
          "BD"
        ]
      },
      "plans": [
        "high_risk"
      ],
      "estimate": {
        "minPercent": 0.64,
        "maxPercent": 0.98,
        "basis": "history_90d"
      },
      "unitsSold30d": 10150,
      "campaign": {
        "status": "paused",
        "currency": "USD",
        "targetCapCents": 1500000,
        "poolCents": 600000,
        "investorCount": 22,
        "startsAt": "2026-10-29T19:00:00Z",
        "endsAt": "2026-12-10T19:00:00Z"
      },
      "watched": true
    },
    {
      "slug": "dhaka-tea-co-green-leaf",
      "name": "Green leaf tea",
      "imageUrl": null,
      "category": "food_and_drink",
      "company": {
        "slug": "dhaka-tea-co",
        "name": "Dhaka Tea Co",
        "logoUrl": null,
        "countries": [
          "BD",
          "GB"
        ]
      },
      "plans": [
        "low_risk"
      ],
      "estimate": {
        "minPercent": 1.54,
        "maxPercent": 1.66,
        "basis": "history_90d"
      },
      "unitsSold30d": 10415,
      "campaign": {
        "status": "fully_funded",
        "currency": "USD",
        "targetCapCents": 2000000,
        "poolCents": 2000000,
        "investorCount": 96,
        "startsAt": "2026-10-02T19:00:00Z",
        "endsAt": "2026-12-13T19:00:00Z"
      },
      "watched": false
    },
    "... aro 2 ta ei shape-er"
  ],
  "nextCursor": null,
  "facets": {
    "categories": [
      {
        "id": "food_and_drink",
        "label": "Food and drink",
        "count": 2
      },
      {
        "id": "home_and_furniture",
        "label": "Home and furniture",
        "count": 2
      },
      {
        "id": "clothing",
        "label": "Clothing",
        "count": 1
      }
    ],
    "countries": [
      {
        "code": "BD",
        "count": 5
      },
      {
        "code": "GB",
        "count": 2
      },
      {
        "code": "AE",
        "count": 1
      }
    ]
  }
}
```

### 24. Products (filter)

`GET /api/products?category=food_and_drink&plan=low_risk&sort=most_funded`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "slug": "dhaka-tea-co-green-leaf",
      "name": "Green leaf tea",
      "imageUrl": null,
      "category": "food_and_drink",
      "company": {
        "slug": "dhaka-tea-co",
        "name": "Dhaka Tea Co",
        "logoUrl": null,
        "countries": [
          "BD",
          "GB"
        ]
      },
      "plans": [
        "low_risk"
      ],
      "estimate": {
        "minPercent": 1.54,
        "maxPercent": 1.66,
        "basis": "history_90d"
      },
      "unitsSold30d": 10415,
      "campaign": {
        "status": "fully_funded",
        "currency": "USD",
        "targetCapCents": 2000000,
        "poolCents": 2000000,
        "investorCount": 96,
        "startsAt": "2026-10-02T19:00:00Z",
        "endsAt": "2026-12-13T19:00:00Z"
      },
      "watched": false
    },
    {
      "slug": "dhaka-tea-co-premium-blend",
      "name": "Premium tea blend",
      "imageUrl": null,
      "category": "food_and_drink",
      "company": {
        "slug": "dhaka-tea-co",
        "name": "Dhaka Tea Co",
        "logoUrl": null,
        "countries": [
          "BD",
          "GB"
        ]
      },
      "plans": [
        "high_risk",
        "low_risk"
      ],
      "estimate": {
        "minPercent": 0.11,
        "maxPercent": 0.17,
        "basis": "history_90d"
      },
      "unitsSold30d": 10333,
      "campaign": {
        "status": "live",
        "currency": "USD",
        "targetCapCents": 5000000,
        "poolCents": 3200000,
        "investorCount": 214,
        "startsAt": "2026-08-28T19:00:00Z",
        "endsAt": "2026-12-05T19:00:00Z"
      },
      "watched": true
    }
  ],
  "nextCursor": null,
  "facets": {
    "categories": [
      {
        "id": "food_and_drink",
        "label": "Food and drink",
        "count": 2
      },
      {
        "id": "clothing",
        "label": "Clothing",
        "count": 1
      },
      {
        "id": "home_and_furniture",
        "label": "Home and furniture",
        "count": 1
      }
    ],
    "countries": [
      {
        "code": "BD",
        "count": 2
      },
      {
        "code": "GB",
        "count": 2
      }
    ]
  }
}
```

### 25. Product detail

`GET /api/products/dhaka-tea-co-premium-blend`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "slug": "dhaka-tea-co-premium-blend",
  "name": "Premium tea blend",
  "imageUrl": null,
  "category": "food_and_drink",
  "company": {
    "slug": "dhaka-tea-co",
    "name": "Dhaka Tea Co",
    "logoUrl": null,
    "countries": [
      "BD",
      "GB"
    ]
  },
  "plans": [
    "high_risk",
    "low_risk"
  ],
  "estimate": {
    "minPercent": 0.11,
    "maxPercent": 0.17,
    "basis": "history_90d"
  },
  "unitsSold30d": 10333,
  "campaign": {
    "status": "live",
    "currency": "USD",
    "targetCapCents": 5000000,
    "poolCents": 3200000,
    "investorCount": 214,
    "startsAt": "2026-08-28T19:00:00Z",
    "endsAt": "2026-12-05T19:00:00Z"
  },
  "watched": true,
  "description": "Premium tea blend by Dhaka Tea Co. Demo product for testing the investor app.",
  "metrics": {
    "currency": "USD",
    "unitsSold30d": 10333,
    "revenue30dCents": 5166500,
    "stockInMarket": 3180,
    "marginPercent": 18,
    "priceCents": 500
  },
  "investorSharePercent": 40,
  "limits": {
    "minInvestmentCents": 5000,
    "maxInvestmentCents": 500000,
    "spaceLeftCents": 1800000
  },
  "risks": [
    "Material prices can rise.",
    "Sales are lower in some seasons."
  ],
  "documents": [
    {
      "id": "346dc6f6-cee0-4c0f-b4ba-b3e0bb13eea2",
      "title": "2025 accounts",
      "type": "pdf",
      "sizeBytes": 45
    }
  ],
  "dataUpdatedAt": "2026-12-01T19:02:00Z",
  "live": true
}
```

### 25a. Document link

`GET /api/products/dhaka-tea-co-premium-blend/documents/346dc6f6-cee0-4c0f-b4ba-b3e0bb13eea2`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "url": "http://localhost:4000/v1/files/listed/e3144b68-4591-45ef-8ee7-b8e05a646cdc/accounts.pdf?expires=1796153298&name=2025+accounts.pdf&signature=<signature>",
  "expiresAt": "2026-12-01T19:28:18Z"
}
```

### 26. Unit value 1D

`GET /api/products/dhaka-tea-co-premium-blend/unit-value?range=1D`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "range": "1D",
  "interval": "1h",
  "candles": [
    {
      "t": "2026-11-30T19:00:00Z",
      "o": 114.798698,
      "h": 114.798698,
      "l": 114.796431,
      "c": 114.796431
    },
    {
      "t": "2026-11-30T20:00:00Z",
      "o": 114.796431,
      "h": 114.805141,
      "l": 114.796431,
      "c": 114.805141
    },
    {
      "t": "2026-11-30T21:00:00Z",
      "o": 114.805141,
      "h": 114.835579,
      "l": 114.805141,
      "c": 114.835579
    },
    "... aro 21 ta ei shape-er"
  ],
  "updatedAt": "2026-12-01T19:02:00Z"
}
```

### 26. Unit value 1M

`GET /api/products/dhaka-tea-co-premium-blend/unit-value?range=1M`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "range": "1M",
  "interval": "1d",
  "candles": [
    {
      "t": "2026-10-31T00:00:00Z",
      "o": 109.720458,
      "h": 109.895561,
      "l": 109.720458,
      "c": 109.895561
    },
    {
      "t": "2026-11-01T00:00:00Z",
      "o": 109.895561,
      "h": 110.14798,
      "l": 109.895561,
      "c": 110.14798
    },
    {
      "t": "2026-11-02T00:00:00Z",
      "o": 110.14798,
      "h": 110.30068,
      "l": 110.139733,
      "c": 110.30068
    },
    "... aro 28 ta ei shape-er"
  ],
  "updatedAt": "2026-12-01T19:02:00Z"
}
```

### 27. Sales 30D

`GET /api/products/dhaka-tea-co-premium-blend/sales?range=30D`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "range": "30D",
  "currency": "USD",
  "interval": "1d",
  "points": [
    {
      "period": "2026-11-02",
      "unitsSold": 319,
      "revenueCents": 159500,
      "profitCents": 11084,
      "paidToInvestorsCents": 4433
    },
    {
      "period": "2026-11-03",
      "unitsSold": 354,
      "revenueCents": 177000,
      "profitCents": 14437,
      "paidToInvestorsCents": 5774
    },
    {
      "period": "2026-11-04",
      "unitsSold": 344,
      "revenueCents": 172000,
      "profitCents": 8851,
      "paidToInvestorsCents": 3540
    },
    "... aro 27 ta ei shape-er"
  ]
}
```

### 27. Sales 6M

`GET /api/products/dhaka-tea-co-premium-blend/sales?range=6M`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "range": "6M",
  "currency": "USD",
  "interval": "1mo",
  "points": [
    {
      "period": "2026-08",
      "unitsSold": 1135,
      "revenueCents": 567500,
      "profitCents": 37307,
      "paidToInvestorsCents": 14922
    },
    {
      "period": "2026-09",
      "unitsSold": 10229,
      "revenueCents": 5114500,
      "profitCents": 353615,
      "paidToInvestorsCents": 141446
    },
    {
      "period": "2026-10",
      "unitsSold": 10892,
      "revenueCents": 5446000,
      "profitCents": 364031,
      "paidToInvestorsCents": 145612
    },
    "... aro 2 ta ei shape-er"
  ]
}
```

## 29, 30, A63. Update ar prosno

### A63. Company update post (admin)

`POST /api/admin/products/dhaka-tea-co-premium-blend/updates`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "title": "Winter harvest is in",
  "body": "We collected the winter harvest this week.\nPacking starts on Monday."
}
```


Response `201`:

```json
{
  "id": "52095fc3-aa6c-43ef-a7ae-f78f21d4fcb2",
  "title": "Winter harvest is in",
  "body": "We collected the winter harvest this week.\nPacking starts on Monday.",
  "postedAt": "2026-12-01T19:13:23Z",
  "editedAt": null,
  "notified": 2
}
```

### 29. Updates

`GET /api/products/dhaka-tea-co-premium-blend/updates`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "52095fc3-aa6c-43ef-a7ae-f78f21d4fcb2",
      "title": "Winter harvest is in",
      "body": "We collected the winter harvest this week.\nPacking starts on Monday.",
      "postedAt": "2026-12-01T19:13:23Z",
      "editedAt": null
    },
    {
      "id": "530d5b00-560c-4bbd-baec-d9b8c113d549",
      "title": "New shop in Chattogram",
      "body": "We opened a new shop this month.\nSales started well.",
      "postedAt": "2026-11-28T19:00:00Z",
      "editedAt": null
    }
  ],
  "nextCursor": null
}
```

### 30a. Ask a question

`POST /api/products/dhaka-tea-co-premium-blend/questions`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "body": "Where is the tea packed?"
}
```


Response `201`:

```json
{
  "id": "1426d373-cf7a-48f9-a901-271377f03e8e",
  "body": "Where is the tea packed?",
  "askedBy": "Amina R.",
  "askedAt": "2026-12-01T19:13:25Z",
  "answer": null
}
```

### 30. Questions

`GET /api/products/dhaka-tea-co-premium-blend/questions`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "f1a817f4-5ce6-49a7-b3ba-6a441e953438",
      "body": "How often are the sales numbers updated?",
      "askedBy": "Bashir A.",
      "askedAt": "2026-12-01T19:13:27Z",
      "answer": {
        "body": "Every hour, as the shops report their sales.",
        "answeredAt": "2026-12-01T19:13:28Z",
        "editedAt": null
      }
    },
    {
      "id": "1426d373-cf7a-48f9-a901-271377f03e8e",
      "body": "Where is the tea packed?",
      "askedBy": "Amina R.",
      "askedAt": "2026-12-01T19:13:25Z",
      "answer": null
    }
  ],
  "nextCursor": null
}
```

### 31. Company

`GET /api/companies/dhaka-tea-co`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "slug": "dhaka-tea-co",
  "name": "Dhaka Tea Co",
  "logoUrl": null,
  "verified": true,
  "category": "food_and_drink",
  "countries": [
    "BD",
    "GB"
  ],
  "foundedYear": 2018,
  "employees": 85,
  "about": "We grow, pack and sell black tea.",
  "salesChannels": [
    "Retail shops",
    "Online"
  ],
  "currency": "USD",
  "valuationCents": 420000000,
  "dailyRevenueCents": 345800,
  "paidToInvestorsCents": 0,
  "investorCount": 0,
  "revenue12m": [
    {
      "month": "2026-08",
      "revenueCents": 567500
    },
    {
      "month": "2026-09",
      "revenueCents": 5114500
    },
    {
      "month": "2026-10",
      "revenueCents": 10394500
    },
    "... aro 2 ta ei shape-er"
  ],
  "liveCampaigns": [
    {
      "slug": "dhaka-tea-co-premium-blend",
      "name": "Premium tea blend",
      "imageUrl": null,
      "category": "food_and_drink",
      "company": {
        "slug": "dhaka-tea-co",
        "name": "Dhaka Tea Co",
        "logoUrl": null,
        "countries": [
          "BD",
          "GB"
        ]
      },
      "plans": [
        "high_risk",
        "low_risk"
      ],
      "estimate": {
        "minPercent": 0.11,
        "maxPercent": 0.17,
        "basis": "history_90d"
      },
      "unitsSold30d": 10333,
      "campaign": {
        "status": "live",
        "currency": "USD",
        "targetCapCents": 5000000,
        "poolCents": 3200000,
        "investorCount": 214,
        "startsAt": "2026-08-28T19:00:00Z",
        "endsAt": "2026-12-05T19:00:00Z"
      },
      "watched": true
    },
    {
      "slug": "dhaka-tea-co-green-leaf",
      "name": "Green leaf tea",
      "imageUrl": null,
      "category": "food_and_drink",
      "company": {
        "slug": "dhaka-tea-co",
        "name": "Dhaka Tea Co",
        "logoUrl": null,
        "countries": [
          "BD",
          "GB"
        ]
      },
      "plans": [
        "low_risk"
      ],
      "estimate": {
        "minPercent": 1.54,
        "maxPercent": 1.66,
        "basis": "history_90d"
      },
      "unitsSold30d": 10415,
      "campaign": {
        "status": "fully_funded",
        "currency": "USD",
        "targetCapCents": 2000000,
        "poolCents": 2000000,
        "investorCount": 96,
        "startsAt": "2026-10-02T19:00:00Z",
        "endsAt": "2026-12-13T19:00:00Z"
      },
      "watched": false
    }
  ],
  "trackRecord": [],
  "documents": [
    {
      "id": "9121a8db-3af0-4b2d-9168-bd9a78d83b59",
      "title": "Company registration",
      "type": "pdf",
      "sizeBytes": 45
    }
  ],
  "following": false
}
```

### 32a. Watchlist

`GET /api/watchlist`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "slug": "sylhet-crafts-bamboo-lamp",
      "name": "Bamboo lamp",
      "imageUrl": null,
      "category": "home_and_furniture",
      "company": {
        "slug": "sylhet-crafts",
        "name": "Sylhet Crafts",
        "logoUrl": null,
        "countries": [
          "BD"
        ]
      },
      "plans": [
        "high_risk"
      ],
      "estimate": {
        "minPercent": 0.64,
        "maxPercent": 0.98,
        "basis": "history_90d"
      },
      "unitsSold30d": 10150,
      "campaign": {
        "status": "paused",
        "currency": "USD",
        "targetCapCents": 1500000,
        "poolCents": 600000,
        "investorCount": 22,
        "startsAt": "2026-10-29T19:00:00Z",
        "endsAt": "2026-12-10T19:00:00Z"
      },
      "watched": true
    },
    {
      "slug": "sylhet-crafts-cane-chair",
      "name": "Cane chair",
      "imageUrl": null,
      "category": "home_and_furniture",
      "company": {
        "slug": "sylhet-crafts",
        "name": "Sylhet Crafts",
        "logoUrl": null,
        "countries": [
          "BD"
        ]
      },
      "plans": [
        "low_risk"
      ],
      "estimate": {
        "minPercent": 3.33,
        "maxPercent": 3.55,
        "basis": "history_90d"
      },
      "unitsSold30d": 10360,
      "campaign": {
        "status": "live",
        "currency": "USD",
        "targetCapCents": 3000000,
        "poolCents": 900000,
        "investorCount": 41,
        "startsAt": "2026-10-22T19:00:00Z",
        "endsAt": "2026-12-22T19:00:00Z"
      },
      "watched": true
    },
    {
      "slug": "nakshi-wear-kantha-scarf",
      "name": "Kantha scarf",
      "imageUrl": null,
      "category": "clothing",
      "company": {
        "slug": "nakshi-wear",
        "name": "Nakshi Wear",
        "logoUrl": null,
        "countries": [
          "BD",
          "AE"
        ]
      },
      "plans": [
        "high_risk",
        "low_risk"
      ],
      "estimate": {
        "minPercent": -0.5,
        "maxPercent": 3.41,
        "basis": "company_forecast"
      },
      "unitsSold30d": 3529,
      "campaign": {
        "status": "live",
        "currency": "USD",
        "targetCapCents": 4000000,
        "poolCents": 400000,
        "investorCount": 12,
        "startsAt": "2026-11-21T19:00:00Z",
        "endsAt": "2026-12-31T19:00:00Z"
      },
      "watched": true
    },
    "... aro 1 ta ei shape-er"
  ],
  "nextCursor": null
}
```

## 28, 44-46. Invest

### 28. Estimate (low risk)

`GET /api/products/dhaka-tea-co-premium-blend/estimate?plan=low_risk&lockDays=15&amountCents=100000`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "currency": "USD",
  "amountCents": 100000,
  "returnsAt": "2026-12-16T19:13:35Z",
  "goodCents": 102225,
  "expectedCents": 102161,
  "poorCents": 102113,
  "basis": "history_90d"
}
```

### 28. Estimate (high risk)

`GET /api/products/dhaka-tea-co-premium-blend/estimate?plan=high_risk&lockDays=1&amountCents=100000`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "currency": "USD",
  "amountCents": 100000,
  "returnsAt": "2026-12-02T19:13:36Z",
  "goodCents": 100173,
  "expectedCents": 100143,
  "poorCents": 100114,
  "basis": "history_90d"
}
```

### 44. Invest

`POST /api/investments`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "productSlug": "dhaka-tea-co-premium-blend",
  "plan": "high_risk",
  "lockDays": 1,
  "amountCents": 100000,
  "autoRenew": false,
  "acceptedRisk": true
}
```


Response `201`:

```json
{
  "id": "4d3c4c6d-687f-4abb-9cf5-278003f72e5b",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 100000,
  "status": "active",
  "autoRenew": false,
  "createdAt": "2026-12-01T19:13:36Z",
  "maturesAt": "2026-12-02T19:13:36Z",
  "cancellableUntil": "2026-12-01T19:28:36Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 115.035899,
  "currentValueCents": 100000,
  "result": null,
  "renewedFromId": null,
  "renewedToId": null
}
```

### A104. Test: ekhuni payout (labh)

`POST /api/admin/test/investments/4d3c4c6d-687f-4abb-9cf5-278003f72e5b/pay-out-now`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "endUnitValue": 118.486976
}
```


Response `200`:

```json
{
  "id": "4d3c4c6d-687f-4abb-9cf5-278003f72e5b",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 100000,
  "status": "paid_out",
  "autoRenew": false,
  "createdAt": "2026-12-01T19:13:36Z",
  "maturesAt": "2026-12-01T19:13:46Z",
  "cancellableUntil": "2026-12-01T19:28:36Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 118.486976,
  "currentValueCents": 102925,
  "result": {
    "payoutCents": 102925,
    "profitCents": 3000,
    "transactionFeeCents": 75,
    "endUnitValue": 118.486976,
    "paidOutAt": "2026-12-01T19:13:46Z"
  },
  "renewedFromId": null,
  "renewedToId": null,
  "investorId": "165e5672-efde-4423-b9d5-06c48fde5acf",
  "productId": "e3144b68-4591-45ef-8ee7-b8e05a646cdc",
  "transactionFeePercent": 2.5,
  "settlements": []
}
```

### A42. Campaign pause (admin)

`POST /api/admin/products/nakshi-wear-kantha-scarf/campaign/pause`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reason": "Demo: short pause."
}
```


Response `200`:

```json
{
  "id": "88247523-d2b3-4ecd-b745-2f236732044c",
  "slug": "nakshi-wear-kantha-scarf",
  "name": "Kantha scarf",
  "campaign": {
    "status": "paused",
    "currency": "USD",
    "poolCents": 420000,
    "targetCapCents": 4000000,
    "startsAt": "2026-11-21T19:00:00Z",
    "endsAt": "2026-12-31T19:00:00Z"
  }
}
```

### Error udahoron: campaign_paused

`POST /api/investments`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "productSlug": "nakshi-wear-kantha-scarf",
  "plan": "high_risk",
  "lockDays": 1,
  "amountCents": 10000,
  "autoRenew": false,
  "acceptedRisk": true
}
```


Response `409`:

```json
{
  "error": {
    "code": "campaign_paused",
    "message": "This product is paused. Your money is still in your wallet."
  }
}
```

### A43. Campaign resume (admin)

`POST /api/admin/products/nakshi-wear-kantha-scarf/campaign/resume`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reason": "Demo: open again."
}
```


Response `200`:

```json
{
  "id": "88247523-d2b3-4ecd-b745-2f236732044c",
  "slug": "nakshi-wear-kantha-scarf",
  "name": "Kantha scarf",
  "campaign": {
    "status": "live",
    "currency": "USD",
    "poolCents": 400000,
    "targetCapCents": 4000000,
    "startsAt": "2026-11-21T19:00:00Z",
    "endsAt": "2026-12-31T19:00:00Z"
  }
}
```

### 46. Auto-renew off

`PATCH /api/investments/9512074a-9c6f-4a68-af4c-ff63205bd770`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "autoRenew": false
}
```


Response `200`:

```json
{
  "id": "9512074a-9c6f-4a68-af4c-ff63205bd770",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "low_risk",
  "lockDays": 15,
  "currency": "USD",
  "amountCents": 80000,
  "status": "active",
  "autoRenew": false,
  "createdAt": "2026-12-01T19:16:08Z",
  "maturesAt": "2026-12-16T19:16:08Z",
  "cancellableUntil": "2026-12-01T19:31:08Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 115.035899,
  "currentValueCents": 80000,
  "result": null,
  "renewedFromId": null,
  "renewedToId": null
}
```

### 45. Cancel (15 minute-er moddhe)

`POST /api/investments/f841cf9e-8992-411b-bbfe-b3e5012ee98e/cancel`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`



Response `200`:

```json
{
  "id": "f841cf9e-8992-411b-bbfe-b3e5012ee98e",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 15000,
  "status": "cancelled",
  "autoRenew": false,
  "createdAt": "2026-12-01T19:16:38Z",
  "maturesAt": "2026-12-02T19:16:38Z",
  "cancellableUntil": "2026-12-01T19:31:38Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 115.035899,
  "currentValueCents": 15000,
  "result": null,
  "renewedFromId": null,
  "renewedToId": null
}
```

### Error udahoron: below_minimum

`POST /api/investments`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "productSlug": "dhaka-tea-co-premium-blend",
  "plan": "high_risk",
  "lockDays": 1,
  "amountCents": 100,
  "autoRenew": false,
  "acceptedRisk": true
}
```


Response `422`:

```json
{
  "error": {
    "code": "below_minimum",
    "message": "The smallest investment is $50.00"
  }
}
```

### Error udahoron: insufficient_funds

`POST /api/investments`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "productSlug": "dhaka-tea-co-premium-blend",
  "plan": "high_risk",
  "lockDays": 1,
  "amountCents": 400000,
  "autoRenew": false,
  "acceptedRisk": true
}
```


Response `422`:

```json
{
  "error": {
    "code": "insufficient_funds",
    "message": "You don't have enough Available in your wallet for this amount."
  }
}
```

## 47-50. Portfolio

### 16. Wallet summary

`GET /api/wallet/summary`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "currency": "USD",
  "totalCents": 1177955,
  "availableCents": 972370,
  "lockedLowRiskCents": 105000,
  "inHighRiskCents": 75585,
  "pendingCents": 25000,
  "unwithdrawnProfitCents": 2955,
  "nextUnlockAt": "2026-12-08T19:16:29Z",
  "nextPayoutAt": "2026-12-02T19:15:07Z"
}
```

### 47. Portfolio summary

`GET /api/portfolio/summary`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "currency": "USD",
  "investedNowCents": 180585,
  "currentValueCents": 180955,
  "allTimeProfitCents": 2955
}
```

### 48. Active

`GET /api/investments?status=active`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "795ecd6e-8a89-4f52-907f-a4ff8a4287c1",
      "product": {
        "slug": "nakshi-wear-kantha-scarf",
        "name": "Kantha scarf",
        "imageUrl": null,
        "companyName": "Nakshi Wear"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 25000,
      "status": "calculating",
      "autoRenew": false,
      "createdAt": "2026-11-30T13:17:30Z",
      "maturesAt": "2026-12-01T13:17:30Z",
      "cancellableUntil": "2026-11-30T13:32:30Z",
      "startUnitValue": 111.475561,
      "currentUnitValue": 113.127937,
      "currentValueCents": 25370,
      "result": null,
      "renewedFromId": null,
      "renewedToId": null
    },
    {
      "id": "e99696fb-91e4-4909-8b1c-a92234057fb4",
      "product": {
        "slug": "dhaka-tea-co-premium-blend",
        "name": "Premium tea blend",
        "imageUrl": null,
        "companyName": "Dhaka Tea Co"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 30585,
      "status": "active",
      "autoRenew": true,
      "createdAt": "2026-12-01T19:15:07Z",
      "maturesAt": "2026-12-02T19:15:07Z",
      "cancellableUntil": "2026-12-01T19:30:07Z",
      "startUnitValue": 115.035899,
      "currentUnitValue": 115.035899,
      "currentValueCents": 30585,
      "result": null,
      "renewedFromId": "e257d097-17f0-4c64-ae19-e697790855d4",
      "renewedToId": null
    },
    {
      "id": "edd9dead-4942-4a60-81fb-743f1979ac82",
      "product": {
        "slug": "dhaka-tea-co-premium-blend",
        "name": "Premium tea blend",
        "imageUrl": null,
        "companyName": "Dhaka Tea Co"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 20000,
      "status": "active",
      "autoRenew": false,
      "createdAt": "2026-12-01T19:16:22Z",
      "maturesAt": "2026-12-02T19:16:22Z",
      "cancellableUntil": "2026-12-01T19:31:22Z",
      "startUnitValue": 115.035899,
      "currentUnitValue": 115.035899,
      "currentValueCents": 20000,
      "result": null,
      "renewedFromId": null,
      "renewedToId": null
    },
    "... aro 2 ta ei shape-er"
  ],
  "nextCursor": null
}
```

### 48. Completed

`GET /api/investments?status=completed`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "0738ed1e-949a-4d93-97c2-09bfc85f7d87",
      "product": {
        "slug": "nakshi-wear-kantha-scarf",
        "name": "Kantha scarf",
        "imageUrl": null,
        "companyName": "Nakshi Wear"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 20000,
      "status": "paid_out",
      "autoRenew": true,
      "createdAt": "2026-12-01T19:15:25Z",
      "maturesAt": "2026-12-01T19:15:49Z",
      "cancellableUntil": "2026-12-01T19:30:25Z",
      "startUnitValue": 113.503754,
      "currentUnitValue": 114.638792,
      "currentValueCents": 20195,
      "result": {
        "payoutCents": 20195,
        "profitCents": 200,
        "transactionFeeCents": 5,
        "endUnitValue": 114.638792,
        "paidOutAt": "2026-12-01T19:15:49Z"
      },
      "renewedFromId": null,
      "renewedToId": null
    },
    {
      "id": "e257d097-17f0-4c64-ae19-e697790855d4",
      "product": {
        "slug": "dhaka-tea-co-premium-blend",
        "name": "Premium tea blend",
        "imageUrl": null,
        "companyName": "Dhaka Tea Co"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 30000,
      "status": "paid_out",
      "autoRenew": true,
      "createdAt": "2026-12-01T19:14:56Z",
      "maturesAt": "2026-12-01T19:15:07Z",
      "cancellableUntil": "2026-12-01T19:29:56Z",
      "startUnitValue": 115.035899,
      "currentUnitValue": 117.336617,
      "currentValueCents": 30585,
      "result": {
        "payoutCents": 30585,
        "profitCents": 600,
        "transactionFeeCents": 15,
        "endUnitValue": 117.336617,
        "paidOutAt": "2026-12-01T19:15:07Z"
      },
      "renewedFromId": null,
      "renewedToId": "e99696fb-91e4-4909-8b1c-a92234057fb4"
    },
    {
      "id": "cc746baa-d7e8-45cf-bf39-e60cb683f119",
      "product": {
        "slug": "sylhet-crafts-cane-chair",
        "name": "Cane chair",
        "imageUrl": null,
        "companyName": "Sylhet Crafts"
      },
      "plan": "low_risk",
      "lockDays": 7,
      "currency": "USD",
      "amountCents": 40000,
      "status": "paid_out",
      "autoRenew": false,
      "createdAt": "2026-12-01T19:14:28Z",
      "maturesAt": "2026-12-01T19:14:42Z",
      "cancellableUntil": "2026-12-01T19:29:28Z",
      "startUnitValue": 121.673269,
      "currentUnitValue": 118.023071,
      "currentValueCents": 40000,
      "result": {
        "payoutCents": 40000,
        "profitCents": 0,
        "transactionFeeCents": 0,
        "endUnitValue": 118.023071,
        "paidOutAt": "2026-12-01T19:14:42Z"
      },
      "renewedFromId": null,
      "renewedToId": null
    },
    "... aro 2 ta ei shape-er"
  ],
  "nextCursor": null
}
```

### 48. Cancelled

`GET /api/investments?status=cancelled`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "f841cf9e-8992-411b-bbfe-b3e5012ee98e",
      "product": {
        "slug": "dhaka-tea-co-premium-blend",
        "name": "Premium tea blend",
        "imageUrl": null,
        "companyName": "Dhaka Tea Co"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 15000,
      "status": "cancelled",
      "autoRenew": false,
      "createdAt": "2026-12-01T19:16:38Z",
      "maturesAt": "2026-12-02T19:16:38Z",
      "cancellableUntil": "2026-12-01T19:31:38Z",
      "startUnitValue": 115.035899,
      "currentUnitValue": 115.035899,
      "currentValueCents": 15000,
      "result": null,
      "renewedFromId": null,
      "renewedToId": null
    }
  ],
  "nextCursor": null
}
```

### 49. Investment (paid out + renewed)

`GET /api/investments/e257d097-17f0-4c64-ae19-e697790855d4`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "e257d097-17f0-4c64-ae19-e697790855d4",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 30000,
  "status": "paid_out",
  "autoRenew": true,
  "createdAt": "2026-12-01T19:14:56Z",
  "maturesAt": "2026-12-01T19:15:07Z",
  "cancellableUntil": "2026-12-01T19:29:56Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 117.336617,
  "currentValueCents": 30585,
  "result": {
    "payoutCents": 30585,
    "profitCents": 600,
    "transactionFeeCents": 15,
    "endUnitValue": 117.336617,
    "paidOutAt": "2026-12-01T19:15:07Z"
  },
  "renewedFromId": null,
  "renewedToId": "e99696fb-91e4-4909-8b1c-a92234057fb4"
}
```

### 49. Investment (calculating)

`GET /api/investments/795ecd6e-8a89-4f52-907f-a4ff8a4287c1`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "795ecd6e-8a89-4f52-907f-a4ff8a4287c1",
  "product": {
    "slug": "nakshi-wear-kantha-scarf",
    "name": "Kantha scarf",
    "imageUrl": null,
    "companyName": "Nakshi Wear"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 25000,
  "status": "calculating",
  "autoRenew": false,
  "createdAt": "2026-11-30T13:17:30Z",
  "maturesAt": "2026-12-01T13:17:30Z",
  "cancellableUntil": "2026-11-30T13:32:30Z",
  "startUnitValue": 111.475561,
  "currentUnitValue": 113.127937,
  "currentValueCents": 25370,
  "result": null,
  "renewedFromId": null,
  "renewedToId": null
}
```

### 50. Events

`GET /api/investments/e257d097-17f0-4c64-ae19-e697790855d4/events`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
[
  {
    "type": "invested",
    "at": "2026-12-01T19:14:56Z"
  },
  {
    "type": "started",
    "at": "2026-12-01T19:14:56Z"
  },
  {
    "type": "paid_out",
    "at": "2026-12-01T19:15:07Z"
  },
  "... aro 1 ta ei shape-er"
]
```

### 33. Home

`GET /api/home`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "returningSoon": [
    {
      "id": "795ecd6e-8a89-4f52-907f-a4ff8a4287c1",
      "product": {
        "slug": "nakshi-wear-kantha-scarf",
        "name": "Kantha scarf",
        "imageUrl": null,
        "companyName": "Nakshi Wear"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 25000,
      "status": "calculating",
      "autoRenew": false,
      "createdAt": "2026-11-30T13:17:30Z",
      "maturesAt": "2026-12-01T13:17:30Z",
      "cancellableUntil": "2026-11-30T13:32:30Z",
      "startUnitValue": 111.475561,
      "currentUnitValue": 113.127937,
      "currentValueCents": 25370,
      "result": null,
      "renewedFromId": null,
      "renewedToId": null
    },
    {
      "id": "e99696fb-91e4-4909-8b1c-a92234057fb4",
      "product": {
        "slug": "dhaka-tea-co-premium-blend",
        "name": "Premium tea blend",
        "imageUrl": null,
        "companyName": "Dhaka Tea Co"
      },
      "plan": "high_risk",
      "lockDays": 1,
      "currency": "USD",
      "amountCents": 30585,
      "status": "active",
      "autoRenew": true,
      "createdAt": "2026-12-01T19:15:07Z",
      "maturesAt": "2026-12-02T19:15:07Z",
      "cancellableUntil": "2026-12-01T19:30:07Z",
      "startUnitValue": 115.035899,
      "currentUnitValue": 115.035899,
      "currentValueCents": 30585,
      "result": null,
      "renewedFromId": "e257d097-17f0-4c64-ae19-e697790855d4",
      "renewedToId": null
    }
  ],
  "suggested": []
}
```

## Admin: payout (A54, A99-A101, A103)

### A99. Stuck payouts

`GET /api/admin/payouts/stuck`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "investmentId": "795ecd6e-8a89-4f52-907f-a4ff8a4287c1",
      "product": {
        "id": "88247523-d2b3-4ecd-b745-2f236732044c",
        "name": "Kantha scarf",
        "companyName": "Nakshi Wear"
      },
      "investorName": "Amina Rahman",
      "amountCents": 25000,
      "maturesAt": "2026-12-01T13:17:30Z",
      "reason": "data_flagged",
      "missingPeriods": [],
      "flaggedPeriods": [
        "2026-11-30T16:00:00Z"
      ]
    }
  ],
  "nextCursor": null
}
```

### A100. Payout preview (dryRun)

`POST /api/admin/investments/795ecd6e-8a89-4f52-907f-a4ff8a4287c1/payout`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reason": "Demo preview.",
  "useLatestData": true,
  "dryRun": true
}
```


Response `200`:

```json
{
  "calculation": {
    "startUnitValue": 111.475561,
    "endUnitValue": 113.127937,
    "grossCents": 25370,
    "profitCents": 370,
    "lowRiskFloorApplied": false,
    "transactionFeeCents": 9,
    "payoutCents": 25361,
    "periodsUsed": {
      "from": "2026-11-30T13:00:00Z",
      "to": "2026-12-01T13:00:00Z",
      "count": 24
    }
  },
  "missingPeriods": [],
  "flaggedPeriods": [
    "2026-11-30T16:00:00Z"
  ]
}
```

### A54. Flag kora sales period release

`POST /api/admin/products/nakshi-wear-kantha-scarf/sales/2026-11-29T17:00:00.000Z/release`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reason": "Checked with the company."
}
```


Response `200`:

```json
{
  "period": "2026-11-29T17:00:00Z",
  "interval": "1h",
  "unitsSold": 13,
  "revenueCents": 6500,
  "profitCents": 1005,
  "flag": "unusual_value",
  "releasedAt": "2026-12-01T19:18:02Z",
  "lockedAt": null
}
```

### A103. Test: timer shesh

`POST /api/admin/test/investments/af253c62-d13d-44cd-aea3-7034f7cbd809/mature`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "af253c62-d13d-44cd-aea3-7034f7cbd809",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 10000,
  "status": "paid_out",
  "autoRenew": false,
  "createdAt": "2026-12-01T19:18:04Z",
  "maturesAt": "2026-12-01T19:18:12Z",
  "cancellableUntil": "2026-12-01T19:33:04Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 115.035899,
  "currentValueCents": 10000,
  "result": {
    "payoutCents": 10000,
    "profitCents": 0,
    "transactionFeeCents": 0,
    "endUnitValue": 115.035899,
    "paidOutAt": "2026-12-01T19:18:12Z"
  },
  "renewedFromId": null,
  "renewedToId": null,
  "investorId": "aa21a153-a927-4daa-be82-8258e662d1f0",
  "productId": "e3144b68-4591-45ef-8ee7-b8e05a646cdc",
  "transactionFeePercent": 2.5,
  "settlements": []
}
```

### A101. Admin cancel

`POST /api/admin/investments/5ab2c7d6-a54b-4189-87b8-ac715cdc2fbd/cancel`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reason": "Asked by phone."
}
```


Response `200`:

```json
{
  "id": "5ab2c7d6-a54b-4189-87b8-ac715cdc2fbd",
  "product": {
    "slug": "dhaka-tea-co-premium-blend",
    "name": "Premium tea blend",
    "imageUrl": null,
    "companyName": "Dhaka Tea Co"
  },
  "plan": "high_risk",
  "lockDays": 1,
  "currency": "USD",
  "amountCents": 10000,
  "status": "cancelled",
  "autoRenew": false,
  "createdAt": "2026-12-01T19:18:28Z",
  "maturesAt": "2026-12-02T19:18:28Z",
  "cancellableUntil": "2026-12-01T19:33:28Z",
  "startUnitValue": 115.035899,
  "currentUnitValue": 115.035899,
  "currentValueCents": 10000,
  "result": null,
  "renewedFromId": null,
  "renewedToId": null,
  "investorId": "aa21a153-a927-4daa-be82-8258e662d1f0",
  "productId": "e3144b68-4591-45ef-8ee7-b8e05a646cdc",
  "transactionFeePercent": 2.5,
  "settlements": []
}
```

### Payout correction preview

`POST /api/admin/investments/4d3c4c6d-687f-4abb-9cf5-278003f72e5b/adjust`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "endUnitValue": 104,
  "reason": "Demo correction preview.",
  "dryRun": true
}
```


Response `200`:

```json
{
  "currency": "USD",
  "oldPayoutCents": 102925,
  "newPayoutCents": 90406,
  "differenceCents": -12519,
  "takenCents": 12519,
  "notRecoveredCents": 0
}
```

## 38-43. Withdrawal address ar withdraw

### 42. Add address

`POST /api/withdrawal-addresses`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "label": "My Trust Wallet",
  "asset": "USDT",
  "network": "TRC20",
  "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv"
}
```


Response `201`:

```json
{
  "id": "a7a53610-db6b-4e70-b511-471036ff7d06"
}
```

### 42a. Confirm address

`POST /api/withdrawal-addresses/a7a53610-db6b-4e70-b511-471036ff7d06/confirm`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "code": "123456"
}
```


Response `200`:

```json
{
  "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
  "label": "My Trust Wallet",
  "asset": "USDT",
  "network": "TRC20",
  "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
  "status": "cooling_off",
  "readyAt": "2026-12-02T19:19:00Z",
  "createdAt": "2026-12-01T19:18:55Z"
}
```

### 41. Saved addresses (ready + cooling_off)

`GET /api/withdrawal-addresses`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "eaf496ec-37f3-4d16-b39a-c23f7b50fa7b",
      "label": "New exchange address",
      "asset": "USDT",
      "network": "TRC20",
      "address": "TA9pnT7PHL1VsinBCUNSSpyVwnLHocR13v",
      "status": "cooling_off",
      "readyAt": "2026-12-02T19:19:09Z",
      "createdAt": "2026-12-01T19:19:04Z"
    },
    {
      "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
      "label": "My Trust Wallet",
      "asset": "USDT",
      "network": "TRC20",
      "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
      "status": "ready",
      "readyAt": "2026-12-01T19:19:00Z",
      "createdAt": "2026-12-01T19:18:55Z"
    }
  ]
}
```

### 43. Remove address

`DELETE /api/withdrawal-addresses/4d304abd-0cf4-47a6-8684-8a104a37f18e`  
`Authorization: Bearer <accessToken>`



Response `204` (body nai)

### 38. Quote

`GET /api/wallet/withdrawals/quote?amountCents=20000&addressId=a7a53610-db6b-4e70-b511-471036ff7d06`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "quoteId": "dd3e53f4-7c98-4f8d-915b-6c00bc4f1815",
  "currency": "USD",
  "amountCents": 20000,
  "profitPartCents": 2955,
  "feeCents": 73,
  "networkFeeCents": 100,
  "receiveCents": 19827,
  "asset": "USDT",
  "network": "TRC20",
  "arrivesBy": "2026-12-02T01:19:25Z",
  "expiresAt": "2026-12-01T19:34:24Z"
}
```

### 39. Withdraw (SMS code)

`POST /api/wallet/withdrawals`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "amountCents": 20000,
  "addressId": "a7a53610-db6b-4e70-b511-471036ff7d06",
  "quoteId": "dd3e53f4-7c98-4f8d-915b-6c00bc4f1815"
}
```


Response `201`:

```json
{
  "id": "5a9d8785-e5a5-4111-8e40-d9d22b42fa26"
}
```

### 40. Confirm code

`POST /api/wallet/withdrawals/5a9d8785-e5a5-4111-8e40-d9d22b42fa26/confirm`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "code": "123456"
}
```


Response `200`:

```json
{
  "id": "68528690-bc8d-44ed-bc4b-1e313d8995cd",
  "type": "withdrawal",
  "status": "pending",
  "currency": "USD",
  "amountCents": -19827,
  "feeCents": 0,
  "reference": "WD-28871746",
  "investmentId": null,
  "createdAt": "2026-12-01T19:19:35Z",
  "completedAt": null,
  "crypto": {
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "txHash": null,
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  }
}
```

## Admin: withdrawal review (A87-A95)

### A87. Review queue

`GET /api/admin/crypto/withdrawals?reviewStatus=awaiting_review`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "5a9d8785-e5a5-4111-8e40-d9d22b42fa26",
      "type": "withdrawal",
      "status": "pending",
      "currency": "USD",
      "amountCents": -19827,
      "feeCents": 0,
      "reference": "WD-28871746",
      "investmentId": null,
      "createdAt": "2026-12-01T19:19:35Z",
      "completedAt": null,
      "crypto": {
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "txHash": null,
        "explorerUrl": null,
        "confirmations": null,
        "confirmationsRequired": null
      },
      "investor": {
        "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
        "name": "Amina Rahman",
        "joinedAt": "2026-12-01T19:08:14Z",
        "kycStatus": "approved"
      },
      "reviewStatus": "awaiting_review",
      "address": {
        "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
        "name": "My Trust Wallet",
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "addedAt": "2026-12-01T19:18:55Z",
        "addedBy": "investor"
      },
      "quote": {
        "amountCents": 20000,
        "profitPartCents": 2955,
        "withdrawalFeeCents": 73,
        "networkFeeCents": 100,
        "receiveCents": 19827
      },
      "flags": [
        {
          "code": "first_withdrawal_7d",
          "level": "warning",
          "message": "First withdrawal, account 0 days old."
        },
        {
          "code": "deposit_without_invest",
          "level": "warning",
          "message": "Most of the deposited money was never invested."
        },
        {
          "code": "address_new",
          "level": "warning",
          "message": "Address added under 48 hours ago."
        }
      ],
      "history": {
        "depositedCents": 1150000,
        "investedCents": 435585,
        "withdrawnCents": 0,
        "lastWithdrawalAt": null
      },
      "decidedBy": null,
      "decidedAt": null,
      "rejectionReason": null,
      "holdNote": null
    },
    {
      "id": "1863687e-744c-46aa-8174-64b6ebd57f0d",
      "type": "withdrawal",
      "status": "pending",
      "currency": "USD",
      "amountCents": -4900,
      "feeCents": 0,
      "reference": "WD-51734631",
      "investmentId": null,
      "createdAt": "2026-12-01T19:19:51Z",
      "completedAt": null,
      "crypto": {
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "txHash": null,
        "explorerUrl": null,
        "confirmations": null,
        "confirmationsRequired": null
      },
      "investor": {
        "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
        "name": "Amina Rahman",
        "joinedAt": "2026-12-01T19:08:14Z",
        "kycStatus": "approved"
      },
      "reviewStatus": "awaiting_review",
      "address": {
        "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
        "name": "My Trust Wallet",
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "addedAt": "2026-12-01T19:18:55Z",
        "addedBy": "investor"
      },
      "quote": {
        "amountCents": 5000,
        "profitPartCents": 0,
        "withdrawalFeeCents": 0,
        "networkFeeCents": 100,
        "receiveCents": 4900
      },
      "flags": [
        {
          "code": "first_withdrawal_7d",
          "level": "warning",
          "message": "First withdrawal, account 0 days old."
        },
        {
          "code": "deposit_without_invest",
          "level": "warning",
          "message": "Most of the deposited money was never invested."
        },
        {
          "code": "address_new",
          "level": "warning",
          "message": "Address added under 48 hours ago."
        }
      ],
      "history": {
        "depositedCents": 1150000,
        "investedCents": 435585,
        "withdrawnCents": 0,
        "lastWithdrawalAt": null
      },
      "decidedBy": null,
      "decidedAt": null,
      "rejectionReason": null,
      "holdNote": null
    },
    {
      "id": "231ed443-36b5-4093-acab-249676fee13a",
      "type": "withdrawal",
      "status": "pending",
      "currency": "USD",
      "amountCents": -7400,
      "feeCents": 0,
      "reference": "WD-98096845",
      "investmentId": null,
      "createdAt": "2026-12-01T19:20:09Z",
      "completedAt": null,
      "crypto": {
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "txHash": null,
        "explorerUrl": null,
        "confirmations": null,
        "confirmationsRequired": null
      },
      "investor": {
        "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
        "name": "Amina Rahman",
        "joinedAt": "2026-12-01T19:08:14Z",
        "kycStatus": "approved"
      },
      "reviewStatus": "awaiting_review",
      "address": {
        "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
        "name": "My Trust Wallet",
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "addedAt": "2026-12-01T19:18:55Z",
        "addedBy": "investor"
      },
      "quote": {
        "amountCents": 7500,
        "profitPartCents": 0,
        "withdrawalFeeCents": 0,
        "networkFeeCents": 100,
        "receiveCents": 7400
      },
      "flags": [
        {
          "code": "first_withdrawal_7d",
          "level": "warning",
          "message": "First withdrawal, account 0 days old."
        },
        {
          "code": "deposit_without_invest",
          "level": "warning",
          "message": "Most of the deposited money was never invested."
        },
        {
          "code": "address_new",
          "level": "warning",
          "message": "Address added under 48 hours ago."
        }
      ],
      "history": {
        "depositedCents": 1150000,
        "investedCents": 435585,
        "withdrawnCents": 0,
        "lastWithdrawalAt": null
      },
      "decidedBy": null,
      "decidedAt": null,
      "rejectionReason": null,
      "holdNote": null
    },
    "... aro 1 ta ei shape-er"
  ],
  "nextCursor": null,
  "total": 4
}
```

### A88. Review

`GET /api/admin/crypto/withdrawals/5a9d8785-e5a5-4111-8e40-d9d22b42fa26`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "5a9d8785-e5a5-4111-8e40-d9d22b42fa26",
  "type": "withdrawal",
  "status": "pending",
  "currency": "USD",
  "amountCents": -19827,
  "feeCents": 0,
  "reference": "WD-28871746",
  "investmentId": null,
  "createdAt": "2026-12-01T19:19:35Z",
  "completedAt": null,
  "crypto": {
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "txHash": null,
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  },
  "investor": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "name": "Amina Rahman",
    "joinedAt": "2026-12-01T19:08:14Z",
    "kycStatus": "approved"
  },
  "reviewStatus": "awaiting_review",
  "address": {
    "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
    "name": "My Trust Wallet",
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "addedAt": "2026-12-01T19:18:55Z",
    "addedBy": "investor"
  },
  "quote": {
    "amountCents": 20000,
    "profitPartCents": 2955,
    "withdrawalFeeCents": 73,
    "networkFeeCents": 100,
    "receiveCents": 19827
  },
  "flags": [
    {
      "code": "first_withdrawal_7d",
      "level": "warning",
      "message": "First withdrawal, account 0 days old."
    },
    {
      "code": "deposit_without_invest",
      "level": "warning",
      "message": "Most of the deposited money was never invested."
    },
    {
      "code": "address_new",
      "level": "warning",
      "message": "Address added under 48 hours ago."
    }
  ],
  "history": {
    "depositedCents": 1150000,
    "investedCents": 435585,
    "withdrawnCents": 0,
    "lastWithdrawalAt": null
  },
  "decidedBy": null,
  "decidedAt": null,
  "rejectionReason": null,
  "holdNote": null
}
```

### A89. Approve

`POST /api/admin/crypto/withdrawals/5a9d8785-e5a5-4111-8e40-d9d22b42fa26/approve`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "reason": "Checked."
}
```


Response `200`:

```json
{
  "id": "5a9d8785-e5a5-4111-8e40-d9d22b42fa26",
  "type": "withdrawal",
  "status": "pending",
  "currency": "USD",
  "amountCents": -19827,
  "feeCents": 0,
  "reference": "WD-28871746",
  "investmentId": null,
  "createdAt": "2026-12-01T19:19:35Z",
  "completedAt": null,
  "crypto": {
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "txHash": null,
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  },
  "investor": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "name": "Amina Rahman",
    "joinedAt": "2026-12-01T19:08:14Z",
    "kycStatus": "approved"
  },
  "reviewStatus": "approved",
  "address": {
    "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
    "name": "My Trust Wallet",
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "addedAt": "2026-12-01T19:18:55Z",
    "addedBy": "investor"
  },
  "quote": {
    "amountCents": 20000,
    "profitPartCents": 2955,
    "withdrawalFeeCents": 73,
    "networkFeeCents": 100,
    "receiveCents": 19827
  },
  "flags": [
    {
      "code": "first_withdrawal_7d",
      "level": "warning",
      "message": "First withdrawal, account 0 days old."
    },
    {
      "code": "deposit_without_invest",
      "level": "warning",
      "message": "Most of the deposited money was never invested."
    },
    {
      "code": "address_new",
      "level": "warning",
      "message": "Address added under 48 hours ago."
    }
  ],
  "history": {
    "depositedCents": 1150000,
    "investedCents": 435585,
    "withdrawnCents": 0,
    "lastWithdrawalAt": null
  },
  "decidedBy": {
    "kind": "admin",
    "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
    "name": "demo_admin",
    "onBehalfOf": null
  },
  "decidedAt": "2026-12-01T19:20:36Z",
  "rejectionReason": null,
  "holdNote": null
}
```

### Test: withdraw shesh

`POST /api/admin/test/withdrawals/5a9d8785-e5a5-4111-8e40-d9d22b42fa26/complete`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "status": "completed"
}
```


Response `200`:

```json
{
  "id": "5a9d8785-e5a5-4111-8e40-d9d22b42fa26",
  "reviewStatus": "completed"
}
```

### A91. Reject

`POST /api/admin/crypto/withdrawals/1863687e-744c-46aa-8174-64b6ebd57f0d/reject`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "reason": "We couldn't confirm this address belongs to you."
}
```


Response `200`:

```json
{
  "id": "1863687e-744c-46aa-8174-64b6ebd57f0d",
  "type": "withdrawal",
  "status": "failed",
  "currency": "USD",
  "amountCents": -4900,
  "feeCents": 0,
  "reference": "WD-51734631",
  "investmentId": null,
  "createdAt": "2026-12-01T19:19:51Z",
  "completedAt": "2026-12-01T19:20:51Z",
  "crypto": {
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "txHash": null,
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  },
  "investor": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "name": "Amina Rahman",
    "joinedAt": "2026-12-01T19:08:14Z",
    "kycStatus": "approved"
  },
  "reviewStatus": "rejected",
  "address": {
    "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
    "name": "My Trust Wallet",
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "addedAt": "2026-12-01T19:18:55Z",
    "addedBy": "investor"
  },
  "quote": {
    "amountCents": 5000,
    "profitPartCents": 0,
    "withdrawalFeeCents": 0,
    "networkFeeCents": 100,
    "receiveCents": 4900
  },
  "flags": [
    {
      "code": "deposit_without_invest",
      "level": "warning",
      "message": "Most of the deposited money was never invested."
    },
    {
      "code": "address_new",
      "level": "warning",
      "message": "Address added under 48 hours ago."
    }
  ],
  "history": {
    "depositedCents": 1150000,
    "investedCents": 435585,
    "withdrawnCents": 20000,
    "lastWithdrawalAt": "2026-12-01T19:20:36Z"
  },
  "decidedBy": {
    "kind": "admin",
    "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
    "name": "demo_admin",
    "onBehalfOf": null
  },
  "decidedAt": "2026-12-01T19:20:50Z",
  "rejectionReason": "We couldn't confirm this address belongs to you.",
  "holdNote": null
}
```

### A92. Hold

`POST /api/admin/crypto/withdrawals/7b1563c2-2bb6-4191-b5eb-5c8ac097cb8f/hold`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "note": "Checking with the investor."
}
```


Response `200`:

```json
{
  "id": "7b1563c2-2bb6-4191-b5eb-5c8ac097cb8f",
  "type": "withdrawal",
  "status": "pending",
  "currency": "USD",
  "amountCents": -5900,
  "feeCents": 0,
  "reference": "WD-99324416",
  "investmentId": null,
  "createdAt": "2026-12-01T19:20:24Z",
  "completedAt": null,
  "crypto": {
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "txHash": null,
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  },
  "investor": {
    "id": "165e5672-efde-4423-b9d5-06c48fde5acf",
    "name": "Amina Rahman",
    "joinedAt": "2026-12-01T19:08:14Z",
    "kycStatus": "approved"
  },
  "reviewStatus": "on_hold",
  "address": {
    "id": "a7a53610-db6b-4e70-b511-471036ff7d06",
    "name": "My Trust Wallet",
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "addedAt": "2026-12-01T19:18:55Z",
    "addedBy": "investor"
  },
  "quote": {
    "amountCents": 6000,
    "profitPartCents": 0,
    "withdrawalFeeCents": 0,
    "networkFeeCents": 100,
    "receiveCents": 5900
  },
  "flags": [
    {
      "code": "deposit_without_invest",
      "level": "warning",
      "message": "Most of the deposited money was never invested."
    },
    {
      "code": "address_new",
      "level": "warning",
      "message": "Address added under 48 hours ago."
    }
  ],
  "history": {
    "depositedCents": 1150000,
    "investedCents": 435585,
    "withdrawnCents": 20000,
    "lastWithdrawalAt": "2026-12-01T19:20:36Z"
  },
  "decidedBy": null,
  "decidedAt": null,
  "rejectionReason": null,
  "holdNote": "Checking with the investor."
}
```

### A94. Coin settings

`GET /api/admin/settings/networks`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
[
  {
    "asset": "USDT",
    "network": "TRC20",
    "depositsOpen": true,
    "withdrawalsOpen": true,
    "minDepositCents": 2000,
    "minWithdrawalCents": 2000,
    "networkFeeCents": 100,
    "confirmationsRequired": null,
    "typicalMinutes": 3,
    "sortOrder": 1,
    "providerReady": true,
    "updatedBy": {
      "kind": "admin",
      "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
      "name": "demo_admin",
      "onBehalfOf": null
    },
    "updatedAt": "2026-12-01T19:11:51Z"
  },
  {
    "asset": "USDT",
    "network": "ERC20",
    "depositsOpen": true,
    "withdrawalsOpen": true,
    "minDepositCents": 2000,
    "minWithdrawalCents": 2000,
    "networkFeeCents": 500,
    "confirmationsRequired": null,
    "typicalMinutes": 10,
    "sortOrder": 2,
    "providerReady": true,
    "updatedBy": {
      "kind": "admin",
      "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
      "name": "demo_admin",
      "onBehalfOf": null
    },
    "updatedAt": "2026-12-01T19:11:51Z"
  },
  {
    "asset": "USDT",
    "network": "BEP20",
    "depositsOpen": true,
    "withdrawalsOpen": true,
    "minDepositCents": 2000,
    "minWithdrawalCents": 2000,
    "networkFeeCents": 50,
    "confirmationsRequired": null,
    "typicalMinutes": 3,
    "sortOrder": 3,
    "providerReady": true,
    "updatedBy": {
      "kind": "admin",
      "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
      "name": "demo_admin",
      "onBehalfOf": null
    },
    "updatedAt": "2026-12-01T19:11:51Z"
  },
  "... aro 3 ta ei shape-er"
]
```

### A95. Coin setting change

`PUT /api/admin/settings/networks/USDC/ERC20`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "reason": "Demo: typical time.",
  "typicalMinutes": 10
}
```


Response `200`:

```json
{
  "asset": "USDC",
  "network": "ERC20",
  "depositsOpen": true,
  "withdrawalsOpen": true,
  "minDepositCents": 2000,
  "minWithdrawalCents": 2000,
  "networkFeeCents": 500,
  "confirmationsRequired": null,
  "typicalMinutes": 10,
  "sortOrder": 5,
  "providerReady": true,
  "updatedBy": {
    "kind": "admin",
    "id": "137db7c2-5115-4307-bb54-1543bc2c0e82",
    "name": "demo_admin",
    "onBehalfOf": null
  },
  "updatedAt": "2026-12-01T19:21:00Z"
}
```

### 34. History

`GET /api/wallet/transactions?limit=100`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "6f089115-20a8-470a-aed1-53a8ca7f3691",
      "type": "network_fee",
      "status": "pending",
      "currency": "USD",
      "amountCents": -100,
      "feeCents": 0,
      "reference": "WD-99324416",
      "investmentId": null,
      "createdAt": "2026-12-01T19:20:24Z",
      "completedAt": null,
      "crypto": {
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "txHash": null,
        "explorerUrl": null,
        "confirmations": null,
        "confirmationsRequired": null
      }
    },
    {
      "id": "6a891dc0-8215-4985-9fd0-36cb46a37922",
      "type": "withdrawal",
      "status": "pending",
      "currency": "USD",
      "amountCents": -5900,
      "feeCents": 0,
      "reference": "WD-99324416",
      "investmentId": null,
      "createdAt": "2026-12-01T19:20:24Z",
      "completedAt": null,
      "crypto": {
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "txHash": null,
        "explorerUrl": null,
        "confirmations": null,
        "confirmationsRequired": null
      }
    },
    {
      "id": "ce3ffd8a-c2ce-49f3-8426-4f85d879ab0b",
      "type": "withdrawal",
      "status": "pending",
      "currency": "USD",
      "amountCents": -7400,
      "feeCents": 0,
      "reference": "WD-98096845",
      "investmentId": null,
      "createdAt": "2026-12-01T19:20:09Z",
      "completedAt": null,
      "crypto": {
        "asset": "USDT",
        "network": "TRC20",
        "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
        "txHash": null,
        "explorerUrl": null,
        "confirmations": null,
        "confirmationsRequired": null
      }
    },
    "... aro 30 ta ei shape-er"
  ],
  "nextCursor": null
}
```

### 35. Transaction

`GET /api/wallet/transactions/68528690-bc8d-44ed-bc4b-1e313d8995cd`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "68528690-bc8d-44ed-bc4b-1e313d8995cd",
  "type": "withdrawal",
  "status": "completed",
  "currency": "USD",
  "amountCents": -19827,
  "feeCents": 0,
  "reference": "WD-28871746",
  "investmentId": null,
  "createdAt": "2026-12-01T19:19:35Z",
  "completedAt": "2026-12-01T19:20:45Z",
  "crypto": {
    "asset": "USDT",
    "network": "TRC20",
    "address": "TA4X5sRaqwujW2SnefRqrUoFNYserFcXAv",
    "txHash": "091bdab39b0f0407cac5e4e3260d53350181ba6156bab8edcd23b4af4d60053e",
    "explorerUrl": null,
    "confirmations": null,
    "confirmationsRequired": null
  }
}
```

## closing_soon, A111 message

### A111. Message preview (dryRun)

`POST /api/admin/messages`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "audience": {
    "type": "investors",
    "investorIds": [
      "165e5672-efde-4423-b9d5-06c48fde5acf",
      "aa21a153-a927-4daa-be82-8258e662d1f0",
      "f876df80-4bb5-44de-9eb6-6667c2cf5333",
      "... aro 4 ta ei shape-er"
    ]
  },
  "title": "Welcome to the demo",
  "body": "This is a test account. The money here is not real.",
  "link": {
    "kind": "none"
  },
  "dryRun": true
}
```


Response `200`:

```json
{
  "recipientCount": 7
}
```

### A111. Message send

`POST /api/admin/messages`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "audience": {
    "type": "investors",
    "investorIds": [
      "165e5672-efde-4423-b9d5-06c48fde5acf",
      "aa21a153-a927-4daa-be82-8258e662d1f0",
      "f876df80-4bb5-44de-9eb6-6667c2cf5333",
      "... aro 4 ta ei shape-er"
    ]
  },
  "title": "Welcome to the demo",
  "body": "This is a test account. The money here is not real.",
  "link": {
    "kind": "none"
  }
}
```


Response `201`:

```json
{
  "id": "875640b6-d5d4-4587-adc7-65de2abf6f9c",
  "audience": {
    "type": "investors",
    "investorIds": [
      "165e5672-efde-4423-b9d5-06c48fde5acf",
      "aa21a153-a927-4daa-be82-8258e662d1f0",
      "f876df80-4bb5-44de-9eb6-6667c2cf5333",
      "... aro 4 ta ei shape-er"
    ]
  },
  "title": "Welcome to the demo",
  "body": "This is a test account. The money here is not real.",
  "link": {
    "kind": "none"
  },
  "recipientCount": 7,
  "sentBy": "demo_admin",
  "sentAt": "2026-12-01T19:21:23Z"
}
```

### A111. Sent messages

`GET /api/admin/messages`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "875640b6-d5d4-4587-adc7-65de2abf6f9c",
      "body": "This is a test account. The money here is not real.",
      "link": {
        "kind": "none"
      },
      "title": "Welcome to the demo",
      "audience": {
        "type": "investors",
        "investorIds": [
          "165e5672-efde-4423-b9d5-06c48fde5acf",
          "aa21a153-a927-4daa-be82-8258e662d1f0",
          "f876df80-4bb5-44de-9eb6-6667c2cf5333",
          "... aro 4 ta ei shape-er"
        ]
      },
      "recipientCount": 7,
      "sentBy": "demo_admin",
      "sentAt": "2026-12-01T19:21:23Z"
    }
  ],
  "nextCursor": null
}
```

## 51-53. Notification

### 17. Unread count

`GET /api/notifications/unread-count`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "count": 16
}
```

### 51. Notifications

`GET /api/notifications?limit=50`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "data": [
    {
      "id": "3db2ea8b-4109-4af1-b91b-eb8ea300aebc",
      "type": "new_device",
      "title": "New sign-in to your account",
      "body": "Safari on iPhone signed in. If this wasn't you, change your password.",
      "createdAt": "2026-12-01T19:21:30Z",
      "readAt": null,
      "link": {
        "kind": "security"
      }
    },
    {
      "id": "82227b01-98e2-4eb7-a61b-1253ee3e3bc0",
      "type": "platform_message",
      "title": "Welcome to the demo",
      "body": "This is a test account. The money here is not real.",
      "createdAt": "2026-12-01T19:21:24Z",
      "readAt": null,
      "link": {
        "kind": "none"
      }
    },
    {
      "id": "5645c994-d90b-44fc-9611-822828389392",
      "type": "closing_soon",
      "title": "Eid collection closes soon",
      "body": "Investing closes within 24 hours.",
      "createdAt": "2026-12-01T19:21:19Z",
      "readAt": null,
      "link": {
        "kind": "product",
        "id": "nakshi-wear-eid-collection"
      }
    },
    "... aro 13 ta ei shape-er"
  ],
  "nextCursor": null
}
```

### 52. Mark read

`POST /api/notifications/read`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "ids": [
    "0a2bd5b3-27a1-49a2-93d0-9e7f07d30b6c",
    "181fc182-6d1b-4ec0-8ecb-af9555a0294c",
    "e58bb843-2404-4a6e-8887-c9710c138ff3"
  ]
}
```


Response `204` (body nai)

### 53. Email settings

`GET /api/me/notification-settings`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "email": {
    "investments": true,
    "wallet": true,
    "watchlist": true,
    "companyUpdates": true
  }
}
```

### 53. Email settings save

`PUT /api/me/notification-settings`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "email": {
    "investments": true,
    "wallet": true,
    "watchlist": false,
    "companyUpdates": true
  }
}
```


Response `200`:

```json
{
  "email": {
    "investments": true,
    "wallet": true,
    "watchlist": false,
    "companyUpdates": true
  }
}
```

## 54, 55. Statement

### 54. Statements

`GET /api/statements`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
[
  {
    "id": "st_2026_11",
    "period": "2026-11",
    "kind": "monthly",
    "readyAt": "2026-12-01T06:00:00Z"
  }
]
```

### 55. Download link (5 minute)

`GET /api/statements/st_2026_11/download`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "url": "http://localhost:4000/api/statement-files/<signed-token>/vestora-statement-2026-11.pdf",
  "expiresAt": "2026-12-01T19:26:38Z"
}
```

## 56-59. Security

### 56. Devices

`GET /api/me/devices`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
[
  {
    "id": "af544408-fb03-4a6f-8e1f-aa5f1a072ff0",
    "name": "Chrome on Windows",
    "location": null,
    "lastActiveAt": "2026-12-01T19:18:04Z",
    "current": true
  },
  {
    "id": "b194d8f4-9240-47c1-bf9e-90fa18b151cb",
    "name": "Safari on iPhone",
    "location": null,
    "lastActiveAt": "2026-12-01T19:21:40Z",
    "current": false
  }
]
```

### 56. Sign out a device

`DELETE /api/me/devices/b194d8f4-9240-47c1-bf9e-90fa18b151cb`  
`Authorization: Bearer <accessToken>`



Response `204` (body nai)

### 57. Two-step setup

`POST /api/me/2fa/setup`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "19cfb65d-3906-4bd2-acf7-18ee4ec54983"
}
```

### 57. Two-step confirm

`POST /api/me/2fa/confirm`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "id": "19cfb65d-3906-4bd2-acf7-18ee4ec54983",
  "code": "123456"
}
```


Response `200`:

```json
{
  "twoFactorEnabled": true
}
```

### 59. Login (two-step chalu: challenge)

`POST /api/auth/login`

Request:

```json
{
  "username": "demo_2fa",
  "password": "<password>",
  "role": "USER"
}
```


Response `200`:

```json
{
  "twoFactor": {
    "challengeId": "a1ddf574-f2bf-400a-b19b-37a17498b14c",
    "phoneHint": "+880 •••• ••06"
  }
}
```

### 59. Login code

`POST /api/auth/login/2fa`

Request:

```json
{
  "challengeId": "a1ddf574-f2bf-400a-b19b-37a17498b14c",
  "code": "123456"
}
```


Response `200`:

```json
{
  "tokenType": "Bearer",
  "accessToken": "<accessToken>",
  "expiresIn": 900,
  "refreshToken": "<refreshToken>",
  "user": {
    "id": "205c7d03-9388-4437-aa16-92a7d986d4eb",
    "publicId": "2052898684",
    "username": "demo_2fa",
    "mobile": "+8801700000206",
    "role": "USER",
    "status": "ACTIVE",
    "createdAt": "2026-12-01T19:08:56.746Z",
    "kycStatus": "approved",
    "twoFactorEnabled": true,
    "accountStatus": "active",
    "platformNotice": null,
    "actingAs": null
  }
}
```

### 58. Password change

`PUT /api/me/password`  
`Authorization: Bearer <accessToken>`

Request:

```json
{
  "currentPassword": "<currentPassword>",
  "newPassword": "<newPassword>"
}
```


Response `204` (body nai)

### 7. Password forgot

`POST /api/auth/password/forgot`

Request:

```json
{
  "mobile": "+8801700000203"
}
```


Response `204` (body nai)

### 8. Password reset

`POST /api/auth/password/reset`

Request:

```json
{
  "mobile": "+8801700000203",
  "code": "123456",
  "password": "<password>"
}
```


Response `204` (body nai)

## Frozen account

### 6. Me (frozen)

`GET /api/me`  
`Authorization: Bearer <accessToken>`



Response `200`:

```json
{
  "id": "daef2e47-16ac-4b73-99ab-461a7cec3b32",
  "publicId": "8920552604",
  "username": "demo_frozen",
  "mobile": "+8801700000207",
  "role": "USER",
  "status": "ACTIVE",
  "createdAt": "2026-12-01T19:09:04.810Z",
  "kycStatus": "approved",
  "twoFactorEnabled": false,
  "accountStatus": "frozen",
  "platformNotice": null,
  "actingAs": null,
  "mobileVerifiedAt": "2026-12-01T19:09:09.859Z",
  "lastLoginAt": "2026-12-01T19:09:09.859Z"
}
```

### Error udahoron: account_frozen

`POST /api/investments`  
`Authorization: Bearer <accessToken>` · `Idempotency-Key: <uuid>`

Request:

```json
{
  "productSlug": "dhaka-tea-co-premium-blend",
  "plan": "high_risk",
  "lockDays": 1,
  "amountCents": 10000,
  "autoRenew": false,
  "acceptedRisk": true
}
```


Response `403`:

```json
{
  "error": {
    "code": "account_frozen",
    "message": "Your account is on hold. Contact us."
  }
}
```
