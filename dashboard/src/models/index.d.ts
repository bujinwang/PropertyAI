/**
 * Type declaration for the Sequelize connection assumed by the dashboard's
 * leftover model files (`src/models/*.js`).
 *
 * The concrete connection lives in the backend; the dashboard only keeps these
 * models for type/reference purposes, so the connection is declared without
 * opening a real connection or pulling Sequelize into the browser bundle.
 */

import { Sequelize } from 'sequelize';

declare const sequelize: Sequelize;

export default sequelize;
export { sequelize };
