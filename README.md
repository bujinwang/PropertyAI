# 🏠 PropertyManagementAI - Intelligent Property Management Platform

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-20.x-green.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue.svg)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.x-blue.svg)](https://reactjs.org/)
[![React Native](https://img.shields.io/badge/React%20Native-0.74-blue.svg)](https://reactnative.dev/)

PropertyManagementAI is a comprehensive, open-source property management platform that leverages artificial intelligence to revolutionize property operations. Built with modern technologies and AI-powered features, it provides an integrated solution for property managers, owners, tenants, and contractors.

## ✨ Key Features

### 🤖 AI-Powered Capabilities
- **Predictive Maintenance**: AI algorithms predict maintenance needs before issues occur
- **Market Intelligence**: Automated market analysis and rent optimization
- **Risk Assessment**: AI-driven tenant screening and property risk evaluation
- **Content Generation**: Automated property descriptions and marketing content
- **Sentiment Analysis**: Tenant communication analysis for proactive management

### 🏢 Property Management
- **Unified Rental Model**: Streamlined property and unit management
- **Smart Maintenance**: Automated work order routing and vendor management
- **Financial Management**: Comprehensive rent collection and payment processing
- **Tenant Portal**: Self-service portal for tenants with mobile app
- **Document Management**: Digital lease signing and document storage

### 🔧 Technical Excellence
- **Microservices Architecture**: Scalable and maintainable system design
- **Real-time Communication**: WebSocket-based live updates and notifications
- **Multi-database Support**: PostgreSQL for relational data, MongoDB for documents
- **RESTful APIs**: Comprehensive API coverage with OpenAPI documentation
- **Containerized Deployment**: Docker and Kubernetes ready

## 🚀 Project Components

- **Backend**: Node.js API server with TypeScript, Express, Prisma ORM, and MongoDB
- **Dashboard**: React web application for property managers and administrators
- **PropertyApp**: React Native mobile app for tenants and property owners
- **ContractorApp**: React Native mobile app for vendors and contractors

## 🏗️ Architecture

### System Overview
```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   Dashboard     │    │   PropertyApp   │    │  ContractorApp  │
│  (React Web)    │    │ (React Native)  │    │ (React Native)  │
└─────────┬───────┘    └─────────┬───────┘    └─────────┬───────┘
          │                      │                      │
          └──────────────────────┼──────────────────────┘
                                 │
                    ┌─────────────┴─────────────┐
                    │     API Gateway           │
                    │   (Express.js + TS)      │
                    └─────────────┬─────────────┘
                                  │
                ┌─────────────────┼─────────────────┐
                │                 │                 │
    ┌───────────▼───────────┐    │    ┌───────────▼───────────┐
    │    PostgreSQL         │    │    │      MongoDB          │
    │  (Relational Data)    │    │    │  (Documents/Logs)     │
    └───────────────────────┘    │    └───────────────────────┘
                                 │
                    ┌─────────────▼─────────────┐
                    │      AI Services          │
                    │  (Python + Node.js)      │
                    └───────────────────────────┘
```

### Key Design Principles
- **Microservices Architecture**: Modular, scalable service design
- **API-First Development**: RESTful APIs with comprehensive documentation
- **Real-time Communication**: WebSocket integration for live updates
- **AI-Native Design**: Built-in AI capabilities across all workflows
- **Mobile-First**: Progressive web and native mobile applications

## 🚀 Quick Start

### Prerequisites
- Node.js 20.x or later
- PostgreSQL 13+
- MongoDB 4.4+
- Redis 7+ (for caching and sessions)
- Docker (optional, for containerized development)

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/your-username/PropertyManagementAI.git
   cd PropertyManagementAI
   ```

2. **Install dependencies:**
   ```bash
   npm run install:all
   ```

3. **Set up environment variables:**
   ```bash
   cd backend
   cp .env.example .env
   # Edit .env with your database URLs and API keys
   ```

4. **Initialize the database:**
   ```bash
   # Generate the Prisma client, apply every migration, then seed sample data
   npm run db:generate
   npm run db:migrate        # prisma migrate dev (interactive, development)
   npm run db:seed
   ```

   `npm run db:migrate:deploy` is the non-interactive equivalent
   (`prisma migrate deploy`) for CI and fresh environments. All 52 migrations
   are required — the last one,
   `20261202130000_sync_schema_with_migrations`, brings the migration history
   in line with `backend/prisma/schema.prisma`; without it a freshly migrated
   database is missing 36 tables and 24 columns and the seed fails with
   `P2022 ... column 'sessionTimeout' does not exist`.

   > **If your database was created with `prisma db push`**, it has tables but
   > no `_prisma_migrations` history, so `migrate deploy` will fail on the
   > existing tables. Recreate it once with `npm run db:migrate` after dropping
   > the schema, or run
   > `npx prisma migrate reset --force` from `backend/` (destroys data), then
   > `npm run db:seed`.

5. **Start development servers:**
   ```bash
   # Start backend + dashboard together
   npm run dev
   
   # Or start services individually:
   npm run dev:backend    # API server on :3001
   npm run dev:dashboard  # Web dashboard on :3002 (vite.config.ts)
   npm run dev:contractor # Contractor app (Expo)
   npm run dev:propertyapp # Tenant/owner app (Expo)
   ```

6. **Access the applications:**
   - Dashboard: http://localhost:3002
   - API health check: http://localhost:3001/api/health
   - API Documentation: http://localhost:3001/api-docs
   - Mobile apps: Use Expo Go app to scan QR code

   The dashboard's dev server must run on port **3002**: that origin is in the
   backend's CORS allow-list (`backend/src/app.ts`), while Vite's default 5173
   is not, so the browser would block every API call.

   **ML predictions are optional.** `npm run dev:backend` starts Node only;
   every ML call falls back to the rule-based path when the Flask service is
   absent. To run the real service (needs `python3`, `flask` and
   `flask-cors` on `:5001`):

   ```bash
   cd backend && npm run dev:ml
   ```

   Seeded logins all use the password `Password123!` — e.g.
   `admin@propertyai.com` (ADMIN), `sarah.manager@propertyai.com`
   (PROPERTY_MANAGER), `john.tenant@example.com` (TENANT),
   `contractor@propertyai.com` (VENDOR).

### Docker Setup (Alternative)

```bash
# Start all services with Docker Compose
docker-compose up -d

# View logs
docker-compose logs -f
```

## 🧪 Testing

### Running Tests

```bash
# Run all tests
npm test

# Run tests for specific components
npm run test:backend     # Backend unit tests
npm run test:dashboard   # Frontend tests  
npm run test:contractor  # Mobile app tests

# Run tests with coverage
npm run test:coverage

# Run E2E tests
npm run test:e2e
```

### Test Structure
- **Unit Tests**: Jest for backend services and utilities
- **Integration Tests**: API endpoint testing with supertest
- **Frontend Tests**: React Testing Library for components
- **E2E Tests**: Playwright for full user workflows
- **Load Tests**: K6 scripts for performance testing

## 📚 Documentation

- **[API Documentation](./backend/docs/)**: Complete API reference
- **[Architecture Guide](./PROJECT_DOCUMENTATION.md)**: System architecture overview
- **[Contributing Guide](./CONTRIBUTING.md)**: How to contribute to the project
- **[Deployment Guide](./dashboard/DEPLOYMENT.md)**: Production deployment instructions
- **[AI Integration](./backend/docs/ai-orchestration.md)**: AI services documentation

## 🔒 Security

- **Authentication**: JWT with refresh token rotation
- **Authorization**: Role-based access control (RBAC)
- **Data Protection**: Encryption at rest and in transit
- **API Security**: Rate limiting, input validation, CORS
- **Vulnerability Scanning**: Automated security checks in CI/CD

## 🌐 API Reference

The API is fully documented using OpenAPI 3.0 specification:

- **Live Documentation**: http://localhost:3001/api-docs
- **API Contract**: [api-contracts.yml](./backend/docs/api-contracts.yml)

### Core Endpoints

- `POST /api/auth/login` - User authentication
- `GET /api/rentals` - List rental properties
- `POST /api/maintenance` - Create maintenance request
- `GET /api/ai/insights` - Get AI-powered insights
- `POST /api/payments` - Process payments

## 👥 Contributing

We welcome contributions! Please see our [Contributing Guide](CONTRIBUTING.md) for details.

### Quick Contribution Steps
1. Fork the repository
2. Create a feature branch: `git checkout -b feature/amazing-feature`
3. Make your changes and add tests
4. Commit your changes: `git commit -m 'Add amazing feature'`
5. Push to the branch: `git push origin feature/amazing-feature`
6. Open a Pull Request

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🚀 Roadmap

### Current Focus (Q1 2025)
- [ ] Enhanced AI-powered property descriptions
- [ ] Advanced predictive maintenance algorithms
- [ ] Mobile app performance optimizations
- [ ] Multi-language support

### Upcoming Features
- [ ] IoT device integration for smart buildings
- [ ] Advanced analytics dashboard
- [ ] White-label solutions for property management companies
- [ ] Integration with additional payment providers

## 💬 Community & Support

- **GitHub Discussions**: [Ask questions and share ideas](https://github.com/bujinwang/PropertyManagementAI/discussions)
- **Issues**: [Report bugs and request features](https://github.com/bujinwang/PropertyManagementAI/issues)
- **Documentation**: [Comprehensive guides and API docs](./docs/)

## ⭐ Star History

If you find this project useful, please consider giving it a star! It helps others discover the project.

---

**Built with ❤️ by the PropertyManagementAI community**

*Making property management intelligent, efficient, and accessible to everyone.*
